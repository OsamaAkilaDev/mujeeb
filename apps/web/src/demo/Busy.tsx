import { type FormEvent, useRef, useState } from "react";
import type { Lang } from "../widget/strings.ts";
import { strings } from "./strings.ts";

export const button =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 text-sm font-medium";

/** What a visitor can do when today's messages are used up. `keyed`: their own key hit its limit too. */
export function Busy({
  lang,
  keyed,
  onKey,
}: {
  lang: Lang;
  keyed: boolean;
  onKey(key: string): void;
}) {
  const t = strings[lang];
  // uncontrolled: React mirrors a controlled value into the DOM attribute, and this is a secret
  const input = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const el = input.current;
    const key = el?.value.trim() ?? "";
    const ok = /^gsk_[A-Za-z0-9]{20,100}$/.test(key);
    setBad(!ok);
    if (!el || !ok) return el?.focus();
    el.value = "";
    onKey(key);
  };
  return (
    <section className="grid gap-4 rounded-panel bg-surface p-5" aria-labelledby="busy-title">
      <div>
        <h2 id="busy-title" tabIndex={-1} className="scroll-mt-4 text-lg font-semibold">
          {t.busyTitle}
        </h2>
        <p className="text-pretty text-muted">{keyed ? t.busyKeyed : t.busy}</p>
      </div>
      {!keyed && (
        <form onSubmit={submit} className="grid gap-2">
          <label htmlFor="groq-key" className="text-sm font-medium">
            {t.key}
          </label>
          <div className="flex flex-wrap gap-2">
            {/* masked text, not type=password: browsers offer to save passwords */}
            <input
              id="groq-key"
              ref={input}
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              dir="ltr"
              aria-describedby="groq-hint"
              aria-invalid={bad}
              className="min-h-11 min-w-0 flex-1 rounded-control bg-bg px-3 ring-1 ring-muted ring-inset [-webkit-text-security:disc]"
            />
            <button type="submit" className={`${button} bg-accent text-on-accent`}>
              {t.keyUse}
            </button>
          </div>
          <p id="groq-hint" className="text-sm text-pretty text-muted">
            {bad && <strong className="block font-medium text-text">{t.keyBad}</strong>}
            {t.keyHint}{" "}
            <a
              className="font-medium text-text underline underline-offset-4"
              href="https://console.groq.com/keys"
              target="_blank"
              rel="noreferrer"
            >
              {t.keyLink}
            </a>
          </p>
        </form>
      )}
    </section>
  );
}
