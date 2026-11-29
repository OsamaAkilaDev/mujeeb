import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { APICallError, type LanguageModel } from "ai";

export type Tier = "small" | "main";
export type ChainEntry = { provider: string; model: string; lm: LanguageModel };
export type AttemptInfo = {
  provider: string;
  model: string;
  ms: number;
  ok: boolean;
  error?: string;
};

// Model IDs verified 2026-11-29 (Groq docs, OpenRouter /models, Google docs). Config overrides: Task 4.
const GROQ_SMALL = ["openai/gpt-oss-20b"];
const GROQ_MAIN = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const GEMINI_MODEL = "gemini-2.5-flash";
const OPENROUTER_MODEL = "google/gemma-4-31b-it:free";

type RouterEnv = { GROQ_API_KEY: string; GEMINI_API_KEY?: string; OPENROUTER_API_KEY?: string };

/** BYOK key (if set) → Groq models in order → Gemini → OpenRouter. Providers without a key are skipped. */
export const modelChain = (env: RouterEnv, tier: Tier, byokGroqKey?: string): ChainEntry[] => {
  const groqModels = tier === "small" ? GROQ_SMALL : GROQ_MAIN;
  const chain: ChainEntry[] = [];
  const groq = (provider: string, apiKey: string) => {
    const g = createGroq({ apiKey });
    for (const model of groqModels) chain.push({ provider, model, lm: g(model) });
  };
  if (byokGroqKey) groq("groq-byok", byokGroqKey);
  if (env.GROQ_API_KEY) groq("groq", env.GROQ_API_KEY);
  if (env.GEMINI_API_KEY)
    chain.push({
      provider: "gemini",
      model: GEMINI_MODEL,
      lm: createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY })(GEMINI_MODEL),
    });
  if (env.OPENROUTER_API_KEY)
    chain.push({
      provider: "openrouter",
      model: OPENROUTER_MODEL,
      lm: createOpenRouter({ apiKey: env.OPENROUTER_API_KEY }).chat(OPENROUTER_MODEL),
    });
  return chain;
};

// ponytail: cooling is per isolate, not shared across isolates. Upgrade to a DO if 429s repeat across conversations.
const cooling = new Map<string, number>();
export const resetCooling = () => cooling.clear();

const DEFAULT_COOLDOWN_MS = 60_000;

const retryAfterMs = (e: APICallError) => {
  const s = Number(e.responseHeaders?.["retry-after"]);
  return Number.isFinite(s) && s > 0 ? s * 1000 : DEFAULT_COOLDOWN_MS;
};

const shouldMoveOn = (e: unknown): boolean => {
  if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) return true;
  if (!APICallError.isInstance(e)) return false;
  const s = e.statusCode;
  if (s === 429 || s === 404 || (s !== undefined && s >= 500)) return true;
  return /model.*(not found|does not exist)/i.test(e.message);
};

/** Tries each non-cooling entry in order. Moves on for 429/5xx/timeout/model-not-found; rethrows anything else. */
export const withFallback = async <T>(
  chain: ChainEntry[],
  call: (lm: LanguageModel) => Promise<T>,
  onAttempt?: (info: AttemptInfo) => void,
): Promise<T> => {
  let last: unknown = new Error("no LLM provider available");
  for (const { provider, model, lm } of chain) {
    const key = `${provider}:${model}`;
    if ((cooling.get(key) ?? 0) > Date.now()) continue;
    const t0 = Date.now();
    try {
      const out = await call(lm);
      onAttempt?.({ provider, model, ms: Date.now() - t0, ok: true });
      return out;
    } catch (e) {
      onAttempt?.({ provider, model, ms: Date.now() - t0, ok: false, error: String(e) });
      if (!shouldMoveOn(e)) throw e;
      if (APICallError.isInstance(e) && e.statusCode === 429)
        cooling.set(key, Date.now() + retryAfterMs(e));
      last = e;
    }
  }
  throw last;
};
