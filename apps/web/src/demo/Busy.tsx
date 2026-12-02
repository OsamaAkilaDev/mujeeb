import { type FormEvent, useState } from "react";
import type { Lang } from "../widget/strings.ts";
import { strings } from "./strings.ts";

export const button =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 text-sm font-medium";

/** What a visitor can do when today's shared messages are used up. */
export function Busy({
  lang,
  onKey,
  onReplay,
}: {
  lang: Lang;
  onKey(key: string): void;
  onReplay(): void;
}) {
  const t = strings[lang];
  const [key, setKey] = useState("");
  const [bad, setBad] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const k = key.trim();
    const ok = /^gsk_[A-Za-z0-9]{20,100}$/.test(k);
    setBad(!ok);
    if (ok) onKey(k);
  };
  return (
    <section className="grid gap-4 rounded-panel bg-surface p-5" aria-labelledby="busy-title">
      <div role="status">
        <h2 id="busy-title" className="text-lg font-semibold">
          {t.busyTitle}
        </h2>
        <p className="text-pretty text-muted">{t.busy}</p>
      </div>
      <form onSubmit={submit} className="grid gap-2">
        <label htmlFor="groq-key" className="text-sm font-medium">
          {t.key}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="groq-key"
            type="password"
            autoComplete="off"
            dir="ltr"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-describedby="groq-hint"
            aria-invalid={bad}
            className="min-h-11 min-w-0 flex-1 rounded-control bg-bg px-3 ring-1 ring-line ring-inset"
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
      <button type="button" onClick={onReplay} className={`${button} bg-sunken`}>
        {t.watch}
      </button>
    </section>
  );
}
