import { z } from "zod";

/** `ip` is an HMAC of the visitor's address (never the address itself). */
export const Session = z.object({
  id: z.string(),
  exp: z.number(),
  ip: z.string(),
  tenantId: z.string(),
  demoPhone: z.string().optional(),
});
export type Session = z.infer<typeof Session>;

export const SESSION_TTL_MS = 2 * 60 * 60_000;

const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const unb64 = (s: string) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

const hmacKey = (secret: string, usage: "sign" | "verify") => {
  if (!secret) throw new Error("SESSION_SECRET is not set");
  return crypto.subtle.importKey("raw", enc(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    usage,
  ]);
};

/** base64url(HMAC-SHA256(secret, text)): also used to hash IPs. */
export async function hmac(secret: string, text: string) {
  return b64(
    new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc(text))),
  );
}

export async function signSession(secret: string, s: Session) {
  const payload = b64(enc(JSON.stringify(s)));
  return `${payload}.${await hmac(secret, payload)}`;
}

/** The signature is checked (constant-time) before the payload is parsed. Never throws on bad input. */
export async function verifySession(secret: string, token: string): Promise<Session | null> {
  try {
    const [payload, sig, ...rest] = token.split(".");
    if (!payload || !sig || rest.length) return null;
    if (
      !(await crypto.subtle.verify(
        "HMAC",
        await hmacKey(secret, "verify"),
        unb64(sig),
        enc(payload),
      ))
    )
      return null;
    const s = Session.safeParse(JSON.parse(new TextDecoder().decode(unb64(payload))));
    return s.success && s.data.exp > Date.now() ? s.data : null;
  } catch {
    return null;
  }
}
