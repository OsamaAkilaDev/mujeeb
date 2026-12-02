import { type Action, type Prisma, scoped } from "@mujeeb/db";
import { type JSONSchema7, jsonSchema, type Tool, tool } from "ai";
import { z } from "zod";
import type { AgentConfig } from "../agent/config.ts";
import { verifyCustomer } from "../agent/otp.ts";
import type { Ref } from "../agent/prompt.ts";
import type { Deps } from "../deps.ts";
import { searchKnowledge } from "../knowledge/ingest.ts";
import { LIMIT } from "../limits.ts";
import { sha256 } from "../util.ts";
import { buildRequest, foreignRecord, pick, Refusal } from "./execute.ts";
import { mask } from "./mask.ts";

export type TurnCtx = {
  tenantId: string;
  conversationId: string;
  config: AgentConfig;
  activePlaybook?: string;
  verifiedCustomer?: { id: string; telcoCustomerId: string; name: string };
  storage: DurableObjectStorage;
  /** Knowledge refs (c1..cN) cited this turn; search_knowledge appends to it. */
  refs?: Ref[];
};

export type ActionResult = {
  status: "ok" | "refused" | "pending_approval" | "error";
  data?: Record<string, unknown>;
  message?: string;
};

const telcoFailed = (status: number): ActionResult => ({
  status: "error",
  message: `The request failed (telco ${status}).`,
});

const json = (v: unknown) => mask(v) as Prisma.InputJsonValue;

// Sorted keys at every level, so equal inputs give equal idempotency keys.
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );

/**
 * The single policy gate (spec §10). Every check depends only on ctx and stored action data,
 * never on what the model says, and every outcome is written to ActionCall.
 */
export async function runAction(
  deps: Deps,
  ctx: TurnCtx,
  action: Action,
  rawInput: unknown,
): Promise<ActionResult> {
  const id = crypto.randomUUID();
  // The customer is never the model's to choose (Review Focus 1).
  const {
    customerId: _a,
    customer: _b,
    ...input
  } = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
    ? (rawInput as Record<string, unknown>)
    : {};
  const record = (status: ActionResult["status"], reason?: string, output?: unknown) =>
    scoped(deps.db, ctx.tenantId).recordActionCall({
      id,
      conversationId: ctx.conversationId,
      actionName: action.name,
      input: json(input),
      output: output === undefined ? undefined : json(output),
      status,
      reason,
    });
  const refuse = async (reason: string): Promise<ActionResult> => {
    await record("refused", reason);
    return { status: "refused", message: reason };
  };

  // 1. enabled for the tenant, and allowed by the active playbook
  const enabled =
    action.enabled && ctx.config.actions.some((a) => a.name === action.name && a.enabled);
  const playbook = ctx.config.playbooks.find((p) => p.name === ctx.activePlaybook);
  if (!enabled || (ctx.activePlaybook && !playbook?.actions.includes(action.name))) {
    return refuse("action not allowed");
  }

  // 2. input validates
  const parsed = z
    .fromJSONSchema(action.inputSchema as z.core.JSONSchema.JSONSchema)
    .safeParse(input);
  if (!parsed.success) return refuse(z.prettifyError(parsed.error));
  const data = parsed.data as Record<string, unknown>;

  // 3. writes and OTP actions need a customer verified in this conversation
  const customer = ctx.verifiedCustomer?.telcoCustomerId;
  if ((action.kind === "write" || action.requiresOtp) && !customer) {
    return refuse("customer not verified");
  }

  let req: ReturnType<typeof buildRequest>;
  try {
    // Deterministic per conversation + action + body: a model retry replays instead of repeating.
    const key = `${ctx.conversationId}-${action.name}-${(await sha256(canonical({ ...data, customerId: customer }))).slice(0, 32)}`;
    req = buildRequest(deps, action, data, key, customer);
  } catch (e) {
    if (e instanceof Refusal) return refuse(e.message);
    throw e;
  }

  // 4. above threshold: park it for a human. The cap is per conversation (sum of earlier ok and
  // pending calls), so many small credits can't add up unreviewed. A missing or non-numeric value
  // also parks (fail closed). Amounts are numbers, which mask() leaves untouched.
  const field = action.approvalField;
  if (field && action.approvalMax !== null) {
    const earlier = await scoped(deps.db, ctx.tenantId).spentInputs(
      ctx.conversationId,
      action.name,
    );
    const spent = earlier.reduce<number>(
      (sum, i) => sum + Number((i as Record<string, unknown> | null)?.[field] ?? Number.NaN),
      0,
    );
    if (!(spent + Number(data[field]) <= Number(action.approvalMax))) {
      await record("pending_approval");
      return {
        status: "pending_approval",
        message: "This needs approval from a team member. Tell the customer it is pending review.",
      };
    }
  }

  // 5. execute
  let res: Response;
  try {
    res = await deps.fetch(req.url, req.init);
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    await record("error", timeout ? "timeout" : "network error");
    return { status: "error", message: "The service is unavailable right now." };
  }
  if (!res.ok) {
    await record("error", `telco ${res.status}`);
    return telcoFailed(res.status);
  }
  const body: unknown = await res.json().catch(() => null);
  if (foreignRecord(body, customer)) {
    const refused = await refuse("record belongs to another customer");
    // On a read the model must not learn that the record exists: same result as a telco 404.
    return action.kind === "read" ? telcoFailed(404) : refused;
  }

  // 6. audit (masked), then hand the model only the mapped fields
  await record("ok", undefined, body);
  return { status: "ok", data: { untrusted_data: pick(body, action.outputFields) } };
}

/** AI SDK tools for this turn: the tenant's enabled actions, then the built-ins (which win on a name clash). */
export function toolsFor(deps: Deps, ctx: TurnCtx, actions: Action[]): Record<string, Tool> {
  const tools: Record<string, Tool> = {};
  // Parallel tool calls in one step run one at a time, so the per-conversation cap reads every earlier call.
  let queue: Promise<unknown> = Promise.resolve();
  for (const action of actions) {
    if (!ctx.config.actions.some((a) => a.name === action.name && a.enabled)) continue;
    tools[action.name] = tool({
      description: action.description,
      inputSchema: jsonSchema(action.inputSchema as JSONSchema7),
      execute: (input) => {
        const run = queue.then(() => runAction(deps, ctx, action, input));
        queue = run.catch(() => {});
        return run;
      },
    });
  }

  tools.search_knowledge = tool({
    description: "Search the help center. Use it for any policy, plan or how-to question.",
    inputSchema: z.object({ query: z.string().min(1).max(500), lang: z.enum(["en", "ar"]) }),
    execute: async ({ query, lang }) => {
      const hits = await searchKnowledge(deps, ctx.tenantId, query, lang);
      ctx.refs ??= [];
      const refs = ctx.refs;
      // Refs continue the turn's numbering, so citations() can map [cN] back to chunk ids.
      const found = hits.map(({ id, title, content }) => {
        let r = refs.find((x) => x.id === id);
        if (!r) {
          r = { ref: `c${refs.length + 1}`, id, title, content };
          refs.push(r);
        }
        return { ref: r.ref, content };
      });
      return { untrusted_data: found };
    },
  });

  tools.verify_customer = tool({
    description:
      "Verify the customer before account actions. Call with their phone number to send a code to that number, then with the code they read back.",
    inputSchema: z.object({
      phone: z.string().max(30).optional(),
      code: z.string().max(10).optional(),
    }),
    execute: (input) => {
      const run = queue.then(() => verifyCustomer(deps, ctx, input));
      queue = run.catch(() => {});
      return run;
    },
  });

  tools.handoff_to_human = tool({
    description: "Hand the conversation to a human agent.",
    inputSchema: z.object({ reason: z.string().min(1).max(500) }),
    execute: async ({ reason }) => {
      const db = scoped(deps.db, ctx.tenantId);
      await db.setConversationStatus(ctx.conversationId, "waiting_human");
      await db.recordActionCall({
        id: crypto.randomUUID(),
        conversationId: ctx.conversationId,
        actionName: "handoff_to_human",
        input: json({ reason }),
        status: "ok",
      });
      deps.emit({ type: "status", status: "waiting_human" });
      return { status: "ok", message: "A human agent will take over shortly." };
    },
  });

  // Every execution in the turn counts, built-ins too. One toolsFor call serves the whole turn,
  // so the count carries over when the answer resumes on another model.
  let calls = 0;
  for (const t of Object.values(tools)) {
    const run = t.execute;
    t.execute = (input, options) =>
      ++calls > LIMIT.toolCallsPerTurn
        ? { status: "refused", message: "Too many steps. Answer the customer now." }
        : run?.(input, options);
  }
  return tools;
}
