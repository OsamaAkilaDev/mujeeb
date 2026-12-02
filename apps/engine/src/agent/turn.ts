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
import { LIMIT } from "../limits.ts";
import {
  type CallOpts,
  keyRejected,
  TIER_TIMEOUT_MS,
  type Tier,
  withFallback,
} from "../llm/router.ts";
import { hasArabic, latinNumbers, redact } from "../util.ts";
import { parseConfig } from "./config.ts";
import { type Citation, citations, markers, systemPrompt } from "./prompt.ts";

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
  searchQuery: z.string().max(LIMIT.searchQueryChars),
});
type Route = z.infer<typeof Route>;

type Span = Omit<Prisma.SpanCreateManyInput, "tenantId" | "conversationId" | "traceId">;

/** The newest messages (rows are oldest first) that fit LIMIT.historyChars; the newest always stays. */
export function recent<T extends { content: string }>(rows: T[]): T[] {
  let from = rows.length - 1;
  let chars = rows[from]?.content.length ?? 0;
  while (from > 0) {
    chars += rows[from - 1]?.content.length ?? 0;
    if (chars > LIMIT.historyChars) break;
    from--;
  }
  return rows.slice(Math.max(from, 0));
}

const count = (u: LanguageModelUsage) => (u.inputTokens ?? 0) + (u.outputTokens ?? 0);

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
    .catch((e) => void console.error("conversation read failed", redact(e)));
  if (!conversation) return deps.emit({ type: "error", code: "try_again" });
  const { tenantId } = conversation;
  const db = scoped(deps.db, tenantId);
  const traceId = crypto.randomUUID();
  const spans: Span[] = [];
  let tokens = 0;
  const span = (s: Span) =>
    spans.push({
      ...s,
      data: s.data === undefined ? undefined : (mask(s.data) as Prisma.InputJsonValue),
    });

  // On a visitor's own key the chain holds nothing else. Guard and route normally fail open, but a
  // rejected key ends the turn at the first call that hits it.
  const ownKey = deps.chain("main").every((c) => c.provider === "groq-byok");
  const badKey = (e: unknown) => ownKey && keyRejected(e);

  // Persist, then broadcast. A failed write fails the turn with nothing broadcast.
  const say = async (
    role: "customer" | "assistant",
    content: string,
    { cites = [], flagged }: { cites?: Citation[]; flagged?: boolean } = {},
  ) => {
    const row = await db.addMessage({
      conversationId,
      role,
      content,
      traceId,
      citations: role === "assistant" ? cites : undefined,
      flagged,
    });
    deps.emit({ type: "message", role, id: row.id, text: content, citations: cites });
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
        tokens += count(r.usage);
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
    }).catch((e) => {
      if (badKey(e)) throw e;
      return false;
    });

    // 2. Persist the customer message.
    await say("customer", text, { flagged });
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
    const messages: ModelMessage[] = recent(rows).map((m) => ({
      role: m.role === "customer" ? "user" : "assistant",
      content: m.content,
    }));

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
    }).catch((e) => {
      if (badKey(e)) throw e;
      return {
        intent: "other",
        lang: hasArabic(text) ? "ar" : "en",
        dialect: hasArabic(text) ? "msa" : "en",
        needsKnowledge: true,
        searchQuery: text.slice(0, LIMIT.searchQueryChars),
      };
    });
    // A bare phone number or code has no language, and the router calls it English.
    const said = [...rows].reverse().find((m) => m.role === "assistant")?.content;
    if (said && !/\p{L}/u.test(text)) {
      route.lang = hasArabic(said) ? "ar" : "en";
      if (route.lang === "ar" && route.dialect === "en") route.dialect = "msa";
    }
    const playbook = config.playbooks.find((p) => p.intent === route.intent);

    // 5. Retrieve. If it fails, the turn goes on without knowledge.
    let knowledge: NonNullable<TurnCtx["refs"]> = [];
    if (route.needsKnowledge) {
      const t0 = Date.now();
      let data: Span["data"];
      try {
        const hits = await searchKnowledge(deps, tenantId, route.searchQuery, route.lang);
        knowledge = hits.map(({ id, title, content }, i) => ({
          ref: `c${i + 1}`,
          id,
          title,
          content,
        }));
        data = { hits: hits.length };
      } catch (e) {
        data = { error: String(e).slice(0, 200) };
      }
      span({ kind: "retrieval", name: "search_knowledge", ms: Date.now() - t0, data });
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
      let used = 0; // by finished steps: what is known if this attempt fails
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
        onError: () => {}, // the default logs the whole error, request details included; we throw it below
        ...opts,
      });
      try {
        for await (const p of r.fullStream) {
          if (p.type === "text-delta") {
            dirty = true;
            const text = latinNumbers(p.text);
            out += text;
            deps.emit({ type: "delta", text });
          } else if (p.type === "tool-call") dirty = true;
          else if (p.type === "finish-step") {
            dirty = false;
            used += count(p.usage);
          } else if (p.type === "error") throw p.error;
          // the SDK hands the failure to the model and the turn goes on
          else if (p.type === "tool-error")
            span({
              kind: "tool",
              name: p.toolName,
              ms: 0,
              data: { error: String(p.error).slice(0, 200) },
            });
          // a timeout or cancel ends the stream with an abort part, not an error: still a failure
          else if (p.type === "abort")
            throw opts.abortSignal.reason ?? new DOMException("aborted", "AbortError");
        }
      } catch (e) {
        tokens += used;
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
          return { out: latinNumbers(r.text), usage: r.usage };
        })
      ).trim();
      if (!reply) throw new Error("empty reply");
      deps.emit({ type: "delta", text: reply });
    }

    // 7. Persist, then broadcast.
    reply = markers(reply);
    await say("assistant", reply, { cites: citations(reply, ctx.refs ?? []) });
  } catch (e) {
    span({ kind: "llm", name: "turn_failed", ms: 0, data: { error: String(e).slice(0, 200) } });
    deps.emit({ type: "error", code: badKey(e) ? "key_rejected" : "try_again" });
  } finally {
    deps.spent?.(tokens);
    // 8. Spans, off the response path.
    if (spans.length)
      deps.waitUntil(db.addSpans(spans.map((s) => ({ ...s, conversationId, traceId }))));
  }
}
