export const hasArabic = (s: string) => /[؀-ۿ]/.test(s);

/** Full SHA-256 as lowercase hex. */
export const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** Arabic-Indic (U+0660-0669) and Persian (U+06F0-06F9) digits to ASCII. */
export const asciiDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));

/**
 * Owner rule: Arabic text shows 0-9, never Arabic-Indic digits or their separators.
 * Narrow no-break spaces become ordinary ones: "AED 35" ran together in the chat font.
 */
export const latinNumbers = (s: string) =>
  asciiDigits(s)
    .replace(/\u066b/g, ".")
    .replace(/\u066c/g, ",")
    .replace(/\u202f/g, "\u00a0");

/**
 * Rate-limit key for a caller's address. IPv4-mapped IPv6 is that IPv4; other IPv6 is cut to its
 * /64 (normalised) so one visitor can't mint addresses to dodge a per-IP limit.
 */
export function ipKey(ip: string | undefined) {
  if (!ip) return "local";
  if (!ip.includes(":")) return ip;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped?.[1]) return mapped[1];
  const hex = ip.match(/^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i);
  if (hex) {
    const [a = 0, b = 0] = [hex[1], hex[2]].map((h) => Number.parseInt(h ?? "0", 16));
    return [a >> 8, a & 255, b >> 8, b & 255].join(".");
  }
  const [head = "", tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":");
}

export const GROQ_KEYS = /gsk_[A-Za-z0-9]+/g;

/** An error as a loggable string: no attached request details, no Groq keys. */
export const redact = (e: unknown) =>
  String(e instanceof Error ? (e.stack ?? e) : e).replace(GROQ_KEYS, "[groq_key]");

export const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};
