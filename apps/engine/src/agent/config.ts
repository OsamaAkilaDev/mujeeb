import { z } from "zod";

const bilingual = z.object({ en: z.string(), ar: z.string() });
const day = z.tuple([z.string().regex(/^\d\d:\d\d$/), z.string().regex(/^\d\d:\d\d$/)]).nullable();

export const AgentConfig = z.object({
  persona: z.object({
    name: bilingual,
    tone: z.string(),
    formality: z.string(),
    emoji: z.enum(["none", "light"]),
    disclosure: bilingual,
  }),
  languages: z.object({
    enabled: z.array(z.enum(["ar", "en"])).min(1),
    default: z.enum(["ar", "en"]),
    mirrorDialect: z.boolean(),
  }),
  topics: z.object({
    allowed: z.array(z.string()),
    blocked: z.array(z.object({ topic: z.string(), reply: bilingual })),
  }),
  hours: z.object({
    tz: z
      .string()
      .default("Asia/Dubai")
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, "Unknown IANA timezone"),
    schedule: z.partialRecord(z.enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]), day),
    outOfHours: z.enum(["bot_only", "callback"]),
  }),
  escalation: z.object({
    onRequest: z.boolean(),
    maxFailedAttempts: z.number().int().positive(),
    sensitiveTopics: z.array(z.string()),
  }),
  playbooks: z.array(
    z.object({
      name: z.string(),
      intent: z.string(),
      steps: z.array(z.string()),
      actions: z.array(z.string()),
    }),
  ),
  actions: z.array(z.object({ name: z.string(), enabled: z.boolean() })),
  // Per-tier model ID overrides; wired in the router later.
  models: z.object({ small: z.string(), main: z.string() }).partial().optional(),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export function parseConfig(json: unknown): AgentConfig {
  const r = AgentConfig.safeParse(json);
  if (!r.success) throw new Error(`Invalid AgentConfig: ${z.prettifyError(r.error)}`);
  return r.data;
}
