import { type Prisma, scoped } from "@mujeeb/db";
import {
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  Output,
  stepCountIs,
  streamText,
} from "ai";
import { z } from "zod";
import { type TurnCtx, toolsFor } from "../actions/gate.ts";
import { mask } from "../actions/mask.ts";
import type { Deps } from "../deps.ts";
import { searchKnowledge } from "../knowledge/ingest.ts";
import { type CallOpts, TIER_TIMEOUT_MS, type Tier, withFallback } from "../llm/router.ts";
import { hasArabic } from "../util.ts";
import { parseConfig } from "./config.ts";
import { citations, systemPrompt } from "./prompt.ts";

const SAFE_REPLY = {
  en: "I can't help with that request.",
  ar: "لا أستطيع المساعدة في هذا الطلب.",
};
const ANSWER_NOW = "Answer the customer now based on the conversation and tool results so far.";

const Route = z.object({
  intent: z.string().max(60),
  lang: z.enum(["en", "ar"]),
  dialect: z.enum(["msa", "gulf", "egyptian", "arabizi", "en"]),
  needsKnowledge: z.boolean(),
  searchQuery: z.string().max(300),
});
type Route = z.infer<typeof Route>;

type Span = Omit<Prisma.SpanCreateManyInput, "tenantId" | "conversationId" | "traceId">;

/** One customer message through spec §11 steps 2–8. Never throws: failures reach the socket as `error`. */
export async function runTurn(
  deps: Deps,
  conv: { conversationId: string; storage: DurableObjectStorage },
  text: string,
): Promise<void> {
  const { conversationId } = conv;
  // The one unscoped read: ids are unguessable and the socket is token-gated.
  const conversation = await deps.db.conversation
    .findUnique({ where: { id: conversationId } })
    .catch((e) => void console.error("conversation read failed", e));
  if (conversation === undefined) return deps.emit({ type: "error", error: "try again" });
  if (!conversation) return deps.emit({ type: "error", error: "conversation not found" });
  const { tenantId } = conversation;
  const db = scoped(deps.db, tenantId);
  const traceId = crypto.randomUUID();
  const spans: Span[] = [];
  const span = (s: Span) =>
    spans.push({
      ...s,
      data: s.data === undefined ? undefined : (mask(s.data) as Prisma.InputJsonValue),
    });

  // Persist, then broadcast. A failed write fails the turn with nothing broadcast.
  const say = async (role: "customer" | "assistant", content: string, refs: string[] = []) => {
    const row = await db.addMessage({
      conversationId,
      role,
      content,
      traceId,
      citations: role === "assistant" ? refs : undefined,
    });
    deps.emit({ type: "message", role, id: row.id, text: content, citations: refs });
  };

  /** withFallback over the tier's chain; every attempt becomes a span (no prompts, no outputs). */
  const llm = <T>(
    kind: "llm" | "guard",
    name: string,
    tier: Tier,
    call: (lm: LanguageModel, opts: CallOpts) => Promise<{ out: T; usage: LanguageModelUsage }>,
  ) => {
    let usage: LanguageModelUsage | undefined;
    return withFallback(
      deps.chain(tier),
      async (lm, opts) => {
        const r = await call(lm, opts);
        usage = r.usage;
        return r.out;
      },
      (a) =>
        span({
          kind,
          name,
          provider: a.provider,
          model: a.model,
          ms: a.ms,
          tokensIn: a.ok ? usage?.inputTokens : undefined,
          tokensOut: a.ok ? usage?.outputTokens : undefined,
          data: a.ok ? undefined : { error: a.error?.slice(0, 200) },
        }),
      deps.llmTimeoutMs ?? TIER_TIMEOUT_MS[tier],
    );
  };

  try {
    // Handed off or closed: the bot stays silent.
    if (conversation.status !== "bot") return await say("customer", text);

    // 1. Guard. A guard outage fails open: the policy gate is the real enforcement.
    const flagged = await llm("guard", "prompt_guard", "guard", async (lm, opts) => {
      const r = await generateText({ model: lm, prompt: text, ...opts });
      const out = r.text.trim();
      return {
        out: /malicious|jailbreak|injection/i.test(out) || Number(out) >= 0.5,
        usage: r.usage,
      };
    }).catch(() => false);

    // 2. Persist the customer message.
    await say("customer", text);
    if (flagged) {
      const lang = conversation.language === "ar" || hasArabic(text) ? "ar" : "en";
      return await say("assistant", SAFE_REPLY[lang]);
    }

    // 3. Context.
    const [configRow, rows, actions, customer] = await Promise.all([
      conversation.configVersionId
        ? db.configVersion(conversation.configVersionId)
        : db.publishedConfig(),
      db.recentMessages(conversationId, 10),
      db.actions(),
      conversation.customerId && conversation.verifiedAt
        ? db.findCustomer(conversation.customerId)
        : null,
    ]);
    if (!configRow) throw new Error("no published config");
    const config = parseConfig(configRow.config);
    const messages: ModelMessage[] = rows.flatMap((m): ModelMessage[] =>
      m.role === "customer"
        ? [{ role: "user", content: m.content }]
        : m.role === "assistant" || m.role === "agent"
          ? [{ role: "assistant", content: m.content }]
          : [],
    );

    // 4. Route. If every provider fails, a heuristic keeps the turn going.
    const route: Route = await llm("llm", "route", "small", async (lm, opts) => {
      const r = await generateText({
        model: lm,
        output: Output.object({ schema: Route }),
        instructions: `Classify the customer's latest message. intent: one of ${config.playbooks.map((p) => p.intent).join(", ")}, or "other". searchQuery: a short help-center search for it.`,
        messages: messages.slice(-4),
        ...opts,
      });
      return { out: r.output, usage: r.usage };
    }).catch(() => ({
      intent: "other",
      lang: hasArabic(text) ? "ar" : "en",
      dialect: hasArabic(text) ? "msa" : "en",
      needsKnowledge: true,
      searchQuery: text,
    }));
    const playbook = config.playbooks.find((p) => p.intent === route.intent);

    // 5. Retrieve.
    let knowledge: NonNullable<TurnCtx["refs"]> = [];
    if (route.needsKnowledge) {
      const t0 = Date.now();
      const hits = await searchKnowledge(deps, tenantId, route.searchQuery, route.lang);
      knowledge = hits.map((h, i) => ({ ref: `c${i + 1}`, id: h.id, content: h.content }));
      span({
        kind: "retrieval",
        name: "search_knowledge",
        ms: Date.now() - t0,
        data: { hits: hits.length },
      });
    }

    // 6. Answer, streamed.
    const ctx: TurnCtx = {
      tenantId,
      conversationId,
      config,
      activePlaybook: playbook?.name,
      refs: knowledge,
      storage: conv.storage,
      verifiedCustomer: customer?.telcoCustomerId
        ? { id: customer.id, telcoCustomerId: customer.telcoCustomerId, name: customer.name }
        : undefined,
    };
    const system = systemPrompt(config, {
      now: new Date(),
      lang: route.lang,
      dialect: route.dialect,
      verified: !!ctx.verifiedCustomer,
      customerName: ctx.verifiedCustomer?.name,
      knowledge,
      playbook,
    });
    const tools = toolsFor(deps, ctx, actions);
    // A failure at a step boundary resumes on the next model from the completed steps, so tools
    // never re-run. A failure mid-step (text already streamed, or a tool call started) fails the turn.
    let out = "";
    let done: ModelMessage[] = [];
    let stepsDone = 0;
    await llm("llm", "answer", "main", async (lm, opts) => {
      const base = done;
      const baseSteps = stepsDone;
      let dirty = false;
      const r = streamText({
        model: lm,
        instructions: system,
        messages: [...messages, ...base],
        tools,
        stopWhen: stepCountIs(Math.max(1, 6 - baseSteps)),
        prepareStep: ({ stepNumber, responseMessages }) => {
          done = [...base, ...responseMessages];
          stepsDone = baseSteps + stepNumber;
          return undefined;
        },
        ...opts,
      });
      try {
        for await (const p of r.fullStream) {
          if (p.type === "text-delta") {
            dirty = true;
            out += p.text;
            deps.emit({ type: "delta", text: p.text });
          } else if (p.type === "tool-call") dirty = true;
          else if (p.type === "finish-step") dirty = false;
          else if (p.type === "error") throw p.error;
          // a timeout or cancel ends the stream with an abort part, not an error: still a failure
          else if (p.type === "abort")
            throw opts.abortSignal.reason ?? new DOMException("aborted", "AbortError");
        }
      } catch (e) {
        if (dirty) throw new Error("stream failed mid-step", { cause: e });
        throw e;
      }
      done = [...base, ...(await r.responseMessages)];
      return { out: undefined, usage: await r.totalUsage };
    });

    // Step cap with no text (Phase 0 spike): one more call without tools so a reply is never empty.
    let reply = out.trim();
    if (!reply) {
      reply = (
        await llm("llm", "answer_now", "main", async (lm, opts) => {
          const r = await generateText({
            model: lm,
            instructions: `${system}\n\n${ANSWER_NOW}`,
            messages: [...messages, ...done],
            ...opts,
          });
          return { out: r.text, usage: r.usage };
        })
      ).trim();
      if (!reply) throw new Error("empty reply");
      deps.emit({ type: "delta", text: reply });
    }

    // 7. Persist, then broadcast.
    await say("assistant", reply, citations(reply, ctx.refs ?? []));
  } catch (e) {
    span({ kind: "llm", name: "turn_failed", ms: 0, data: { error: String(e).slice(0, 200) } });
    deps.emit({ type: "error", error: "try again" });
  } finally {
    // 8. Spans, off the response path.
    if (spans.length)
      deps.waitUntil(db.addSpans(spans.map((s) => ({ ...s, conversationId, traceId }))));
  }
}
