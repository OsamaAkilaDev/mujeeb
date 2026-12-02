import { GROQ_KEYS } from "../util.ts";

// Order matters: Emirates ID before card (both are long digit runs), card before phone.
// ponytail: a 13-15 digit "00..." international phone is labelled [card]; it is still masked.
const PATTERNS: [RegExp, string][] = [
  [GROQ_KEYS, "[groq_key]"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
  [/\b784[\s-]?\d{4}[\s-]?\d{7}[\s-]?\d\b/g, "[emirates_id]"],
  [/\b\d(?:[\s-]?\d){12,18}\b/g, "[card]"],
  [/(?:\+|\b00)971[\s-]?\d(?:[\s-]?\d){7,8}\b|\b05\d(?:[\s-]?\d){7}\b/g, "[phone]"],
  [/\+\d(?:[\s-]?\d){8,14}\b/g, "[phone]"],
];

/** Replaces Groq keys, phones, emails, Emirates IDs and card numbers anywhere in a JSON-like value. */
export function mask(value: unknown): unknown {
  if (typeof value === "string")
    return PATTERNS.reduce((s, [re, token]) => s.replace(re, token), value);
  if (Array.isArray(value)) return value.map(mask);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v)]));
  }
  return value;
}
