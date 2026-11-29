import { type Action, type Prisma, scoped } from "@mujeeb/db";
import { type JSONSchema7, jsonSchema, type Tool, tool } from "ai";
import { z } from "zod";
import type { AgentConfig } from "../agent/config.ts";
import type { Deps } from "../deps.ts";
import { searchKnowledge } from "../knowledge/ingest.ts";
import { buildRequest, foreignRecord, pick, Refusal } from "./execute.ts";
import { mask } from "./mask.ts";

export type TurnCtx = {
  tenantId: string;
  conversationId: string;
  config: AgentConfig;
  activePlaybook?: string;
  verifiedCustomer?: { id: string; telcoCustomerId: string; name: string };
  storage: DurableObjectStorage;
};

export type ActionResult = {
  status: "ok" | "refused" | "pending_approval" | "error";
  data?: Record<string, unknown>;
  message?: string;
};

const json = (v: unknown) => mask(v) as Prisma.InputJsonValue;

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
    req = buildRequest(deps, action, data, `${ctx.conversationId}-${id}`, customer);
  } catch (e) {
    if (e instanceof Refusal) return refuse(e.message);
    throw e;
  }

  // 4. above threshold: park it for a human. A missing or non-numeric value also parks (fail closed).
  if (action.approvalField && action.approvalMax !== null) {
    if (!(Number(data[action.approvalField]) <= Number(action.approvalMax))) {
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
    return { status: "error", message: `The request failed (telco ${res.status}).` };
  }
  const body: unknown = await res.json().catch(() => null);
  if (foreignRecord(body, customer)) return refuse("record belongs to another customer");

  // 6. audit (masked), then hand the model only the mapped fields
  await record("ok", undefined, body);
  return { status: "ok", data: { untrusted_data: pick(body, action.outputFields) } };
}

/** AI SDK tools for this turn: the tenant's enabled actions, then the built-ins (which win on a name clash). */
export function toolsFor(deps: Deps, ctx: TurnCtx, actions: Action[]): Record<string, Tool> {
  const tools: Record<string, Tool> = {};
  for (const action of actions) {
    if (!ctx.config.actions.some((a) => a.name === action.name && a.enabled)) continue;
    tools[action.name] = tool({
      description: action.description,
      inputSchema: jsonSchema(action.inputSchema as JSONSchema7),
      execute: (input) => runAction(deps, ctx, action, input),
    });
  }

  tools.search_knowledge = tool({
    description: "Search the help center. Use it for any policy, plan or how-to question.",
    inputSchema: z.object({ query: z.string().min(1).max(500), lang: z.enum(["en", "ar"]) }),
    execute: async ({ query, lang }) => {
      const hits = await searchKnowledge(deps, ctx.tenantId, query, lang);
      return { untrusted_data: hits.map(({ id, content }) => ({ id, content })) };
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
      return { status: "ok", message: "A human agent will take over shortly." };
    },
  });
  return tools;
}
