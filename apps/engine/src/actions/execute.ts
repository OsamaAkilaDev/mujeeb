import type { Action } from "@mujeeb/db";
import type { Deps } from "../deps.ts";

// Actions are tenant-editable data: only the telco base URL and known secret names are allowed,
// so an action can't point a key at another host or read an arbitrary env var.
const AUTH_ENV = /^(TELCO_API_KEY|ACTION_SECRET_[A-Z0-9_]+)$/;
const METHODS = new Set(["GET", "POST", "PATCH"]);

export class Refusal extends Error {}

type Built = { url: string; init: RequestInit };

/**
 * Builds the telco request. `{customer}` and a write's `customerId` always come from the
 * verified customer; `input` has already had any LLM-supplied customer keys stripped.
 */
export function buildRequest(
  deps: Deps,
  action: Action,
  input: Record<string, unknown>,
  idempotencyKey: string,
  telcoCustomerId?: string,
): Built {
  const method = action.method.toUpperCase();
  if (!METHODS.has(method)) throw new Refusal("unsupported method");
  if (!action.urlTemplate.startsWith("{base}/")) throw new Refusal("unsupported url");
  if (!AUTH_ENV.test(action.authEnv)) throw new Refusal("unsupported auth");
  const key = deps.env[action.authEnv];
  if (!key) throw new Refusal("auth not configured");

  const rest = { ...input };
  const path = action.urlTemplate
    .slice("{base}".length)
    .replace(/\{(\w+)\}/g, (_, name: string) => {
      const v = name === "customer" ? telcoCustomerId : rest[name];
      if (name !== "customer") delete rest[name];
      if (v === undefined || v === null) throw new Refusal(`missing ${name}`);
      const s = String(v);
      // "." and ".." survive encodeURIComponent and would be resolved as path segments.
      if (s === "." || s === "..") throw new Refusal(`invalid ${name}`);
      return encodeURIComponent(s);
    });
  const base = new URL(deps.env.TELCO_API_URL);
  const url = new URL(base.href.replace(/\/$/, "") + path);
  if (url.origin !== base.origin) throw new Refusal("unsupported url");

  const headers: Record<string, string> = { "x-api-key": key };
  let body: string | undefined;
  if (method === "GET") {
    for (const [k, v] of Object.entries(rest)) if (v != null) url.searchParams.set(k, String(v));
  } else {
    headers["content-type"] = "application/json";
    body = JSON.stringify(
      action.kind === "write" ? { ...rest, customerId: telcoCustomerId } : rest,
    );
  }
  if (action.kind === "write") headers["idempotency-key"] = idempotencyKey;
  return { url: url.href, init: { method, headers, body, signal: AbortSignal.timeout(10_000) } };
}

/** Keeps only `fields` (top-level keys; arrays map per item). */
export function pick(value: unknown, fields: string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => pick(v, fields));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    fields.filter((f) => f in value).map((f) => [f, (value as Record<string, unknown>)[f]]),
  );
}

/** True when any returned record names a customer other than the verified one. */
export function foreignRecord(value: unknown, telcoCustomerId?: string): boolean {
  const items = Array.isArray(value) ? value : [value];
  return items.some(
    (v) =>
      v &&
      typeof v === "object" &&
      "customerId" in v &&
      (v as { customerId: unknown }).customerId !== telcoCustomerId,
  );
}
