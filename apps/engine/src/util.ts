export const hasArabic = (s: string) => /[؀-ۿ]/.test(s);

/** Full SHA-256 as lowercase hex. */
export const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** Arabic-Indic (U+0660-0669) and Persian (U+06F0-06F9) digits to ASCII. */
export const asciiDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
