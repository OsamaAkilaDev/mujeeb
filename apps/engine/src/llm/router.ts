import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { APICallError, type LanguageModel, RetryError } from "ai";

/** `guard` is the prompt-guard classifier: Groq only, no fallbacks. */
export type Tier = "small" | "main" | "guard";
export type ChainEntry = {
  provider: string;
  model: string;
  lm: LanguageModel;
  /** Cooling key override. BYOK entries embed a key hash so tenants never share cooling. Default provider:model. */
  coolId?: string;
  /** Groq counts requested output against the per-minute output limit (OTPM), so cap it per model. */
  maxOutputTokens?: number;
  providerOptions?: CallOpts["providerOptions"];
};
/** Router owns retry policy and output caps: spread into generateText/streamText. */
export type CallOpts = {
  maxRetries: 0;
  abortSignal: AbortSignal;
  maxOutputTokens?: number;
  providerOptions?: Record<string, Record<string, string>>;
};
export type AttemptInfo = {
  provider: string;
  model: string;
  ms: number;
  ok: boolean;
  error?: string;
};

// Model IDs verified 2026-11-29 (Groq docs, OpenRouter /models) and 2026-12-02 (Google docs).
const GROQ_SMALL = ["openai/gpt-oss-20b"];
const GROQ_MAIN = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const GROQ_GUARD = ["meta-llama/llama-prompt-guard-2-86m"];
// Free-tier OTPM: Qwen 1000 (a 1033-token ask was refused), so it gets 900 and low reasoning.
const GROQ_OPTS: Record<string, Pick<ChainEntry, "maxOutputTokens" | "providerOptions">> = {
  "openai/gpt-oss-20b": { maxOutputTokens: 1024 },
  "openai/gpt-oss-120b": { maxOutputTokens: 1024 },
  "qwen/qwen3.8-27b": {
    maxOutputTokens: 900,
    providerOptions: { groq: { reasoningEffort: "low" } },
  },
};
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const OPENROUTER_MODEL = "google/gemma-4-31b-it:free";

// Non-reversible 53-bit hash (cyrb53); the raw key never lands in the cooling map.
const hash = (str: string) => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};

type RouterEnv = { GROQ_API_KEY: string; GEMINI_API_KEY?: string; OPENROUTER_API_KEY?: string };

/** BYOK key (if set) → Groq models in order → Gemini → OpenRouter. Providers without a key are skipped. */
export const modelChain = (env: RouterEnv, tier: Tier, byokGroqKey?: string): ChainEntry[] => {
  const groqModels = { small: GROQ_SMALL, main: GROQ_MAIN, guard: GROQ_GUARD }[tier];
  const chain: ChainEntry[] = [];
  const groq = (provider: string, apiKey: string) => {
    const g = createGroq({ apiKey });
    for (const model of groqModels)
      chain.push({
        provider,
        model,
        lm: g(model),
        ...GROQ_OPTS[model],
        coolId: provider === "groq-byok" ? `${provider}:${hash(apiKey)}:${model}` : undefined,
      });
  };
  if (byokGroqKey) groq("groq-byok", byokGroqKey);
  if (env.GROQ_API_KEY) groq("groq", env.GROQ_API_KEY);
  if (tier === "guard") return chain;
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

/** Per-attempt timeout: a stalled provider costs this at each stage, so the quick tiers get less. */
export const TIER_TIMEOUT_MS: Record<Tier, number> = { guard: 10_000, small: 10_000, main: 45_000 };
const DEFAULT_COOLDOWN_MS = 60_000;

const retryAfterMs = (e: APICallError) => {
  const s = Number(e.responseHeaders?.["retry-after"]);
  return Number.isFinite(s) && s > 0 ? s * 1000 : DEFAULT_COOLDOWN_MS;
};

const unwrap = (e: unknown) => (RetryError.isInstance(e) ? e.lastError : e);

/** The provider refused the API key itself (also when that error is wrapped by another). */
export const keyRejected = (e: unknown): boolean => {
  for (let x = e; x instanceof Error; x = RetryError.isInstance(x) ? x.lastError : x.cause)
    if (APICallError.isInstance(x) && (x.statusCode === 401 || x.statusCode === 403)) return true;
  return false;
};

const shouldMoveOn = (e: unknown): boolean => {
  if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) return true;
  if (!APICallError.isInstance(e)) return false;
  const s = e.statusCode;
  if (s === 429 || s === 404 || s === 413 || (s !== undefined && s >= 500)) return true;
  return /model.*(not found|does not exist)/i.test(e.message);
};

/** Tries each non-cooling entry in order. Moves on for 429/413/5xx/timeout/model-not-found; rethrows anything else. */
export const withFallback = async <T>(
  chain: ChainEntry[],
  call: (lm: LanguageModel, opts: CallOpts) => Promise<T>,
  onAttempt?: (info: AttemptInfo) => void,
  timeoutMs = TIER_TIMEOUT_MS.main,
): Promise<T> => {
  let last: unknown = new Error("no LLM provider available");
  for (const { provider, model, lm, coolId, maxOutputTokens, providerOptions } of chain) {
    const key = coolId ?? `${provider}:${model}`;
    if ((cooling.get(key) ?? 0) > Date.now()) continue;
    const t0 = Date.now();
    try {
      const out = await call(lm, {
        maxRetries: 0,
        // a stalled provider must not hold the turn (and its queue slot) forever; fresh per attempt
        abortSignal: AbortSignal.timeout(timeoutMs),
        maxOutputTokens,
        providerOptions,
      });
      onAttempt?.({ provider, model, ms: Date.now() - t0, ok: true });
      return out;
    } catch (raw) {
      const e = unwrap(raw);
      onAttempt?.({ provider, model, ms: Date.now() - t0, ok: false, error: String(e) });
      if (!shouldMoveOn(e)) throw raw;
      if (APICallError.isInstance(e) && e.statusCode === 429)
        cooling.set(key, Date.now() + retryAfterMs(e));
      else if (e instanceof Error && e.name === "TimeoutError")
        cooling.set(key, Date.now() + DEFAULT_COOLDOWN_MS);
      last = e;
    }
  }
  throw last;
};
