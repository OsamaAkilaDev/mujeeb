import { CheckCircleIcon, CircleIcon } from "@phosphor-icons/react";
import type { Lang } from "../widget/strings.ts";
import { strings } from "./strings.ts";

export type Persona = { id: string; name: string; phone: string };
export const first = (p: Persona) => p.name.split(" ")[0] ?? "";
export const nameOf = (p: Persona, lang: Lang) => strings[lang].names[first(p)] ?? p.name;

export function PersonaPicker({
  people,
  value,
  lang,
  onPick,
}: {
  people: Persona[];
  value: string;
  lang: Lang;
  onPick(id: string): void;
}) {
  const t = strings[lang];
  return (
    <fieldset className="grid gap-2">
      <legend className="sr-only">{t.people}</legend>
      {people.map((p) => (
        <label
          key={p.id}
          className="group grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-control px-4 py-3 has-checked:bg-solid has-checked:text-on-solid has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-text"
        >
          <input
            type="radio"
            name="persona"
            className="sr-only"
            checked={p.id === value}
            onChange={() => onPick(p.id)}
          />
          <span>
            <span className="block font-semibold">
              <bdi>{nameOf(p, lang)}</bdi>
            </span>
            <span className="block text-sm text-muted group-has-checked:text-on-solid">
              {t.situation[first(p)]}
            </span>
          </span>
          <CircleIcon aria-hidden className="size-5 text-muted group-has-checked:hidden" />
          <CheckCircleIcon
            aria-hidden
            className="hidden size-5 text-accent group-has-checked:block"
          />
        </label>
      ))}
    </fieldset>
  );
}
