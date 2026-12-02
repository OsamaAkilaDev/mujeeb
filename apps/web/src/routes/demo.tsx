import { TranslateIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Busy, button } from "../demo/Busy.tsx";
import { Chat, type ChatHandle } from "../demo/Chat.tsx";
import { nameOf, type Persona, PersonaPicker } from "../demo/PersonaPicker.tsx";
import { Phone, useCodes } from "../demo/Phone.tsx";
import recording from "../demo/replay.json";
import { strings } from "../demo/strings.ts";
import type { Session } from "../widget/socket.ts";
import type { Lang } from "../widget/strings.ts";
import type { Step } from "../widget/Widget.tsx";

type Recorded = { at: number; event: { type: string; code?: string } };
const steps = recording.steps as Recorded[];
const chatSteps = steps.filter((s) => s.event.type !== "otp") as unknown as Step[];

/** Codes of the recorded chat, appearing when they did. */
function useReplayCodes(on: boolean) {
  const [codes, setCodes] = useState<string[]>([]);
  useEffect(() => {
    setCodes([]);
    if (!on) return;
    const timers = steps.flatMap(({ at, event: { type, code } }) =>
      type === "otp" && code ? [setTimeout(() => setCodes((c) => [code, ...c]), at)] : [],
    );
    return () => timers.forEach(clearTimeout);
  }, [on]);
  return codes;
}

export function Demo() {
  const [lang, setLang] = useState<Lang>(() =>
    new URLSearchParams(location.search).get("lang") === "en" ? "en" : "ar",
  );
  const [picked, setPicked] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  // stays true once the shared messages ran out: the way forward must not vanish on the next event
  const [spent, setSpent] = useState(false);
  const [groqKey, setGroqKey] = useState("");
  const [replaying, setReplaying] = useState(false);
  const chat = useRef<ChatHandle>(null);
  const t = strings[lang];
  const { data, isError, refetch } = useQuery({
    queryKey: ["tenant", "rimal"],
    queryFn: async (): Promise<{ personas: Persona[] }> => {
      const r = await fetch("/v1/rimal");
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  const people = useMemo(() => data?.personas ?? [], [data]);
  const by = (n: string) => people.find((p) => p.name.startsWith(n));
  const persona = replaying
    ? by(recording.persona)
    : (people.find((p) => p.id === picked) ?? by("Fatima") ?? people[0]);
  const live = useCodes(session);
  const recorded = useReplayCodes(replaying);

  return (
    <div className="mx-auto max-w-[1280px] px-4 pb-8 sm:px-6">
      <header className="flex h-[72px] items-center justify-between">
        <span className="text-xl font-bold">{t.brand}</span>
        <button
          type="button"
          lang={lang === "ar" ? "en" : "ar"}
          onClick={() => setLang(lang === "ar" ? "en" : "ar")}
          className={`${button} bg-sunken`}
        >
          <TranslateIcon aria-hidden className="size-5" />
          {t.other}
        </button>
      </header>
      <main className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,400px)] md:gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)_250px]">
        <section className="grid gap-6 xl:gap-8">
          <div className="grid gap-4">
            <h1 className="text-[clamp(1.75rem,3.2vw,2.75rem)] leading-[1.3] font-semibold text-balance">
              {t.title}
            </h1>
            <p className="max-w-[42ch] text-pretty text-muted">{t.lead}</p>
          </div>
          {isError && (
            <div role="alert" className="flex flex-wrap items-center gap-4">
              {t.failed}
              <button type="button" onClick={() => refetch()} className={`${button} bg-sunken`}>
                {t.retry}
              </button>
            </div>
          )}
          {persona && !replaying && (
            <PersonaPicker people={people} value={persona.id} lang={lang} onPick={setPicked} />
          )}
          {replaying ? (
            <button
              type="button"
              onClick={() => setReplaying(false)}
              className={`${button} justify-self-start bg-accent text-on-accent`}
            >
              {t.back}
            </button>
          ) : spent && !groqKey ? (
            <Busy lang={lang} onKey={setGroqKey} onReplay={() => setReplaying(true)} />
          ) : (
            <div className="grid gap-3">
              <h2 className="text-sm font-medium">{t.ask}</h2>
              <ul className="flex flex-wrap gap-2">
                {t.prompts.map((p) => (
                  <li key={p}>
                    <button
                      type="button"
                      onClick={() => chat.current?.ask(p)}
                      className="min-h-11 rounded-control bg-sunken px-4 py-2 text-start text-sm"
                    >
                      {p}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {groqKey && !replaying && (
            <p role="status" className="flex flex-wrap items-center gap-3 text-sm">
              {t.keyOn}
              <button
                type="button"
                onClick={() => setGroqKey("")}
                className={`${button} bg-sunken`}
              >
                {t.keyOff}
              </button>
            </p>
          )}
          <p className="max-w-[60ch] text-sm text-pretty text-muted">{t.note}</p>
        </section>
        {persona && (
          <div className="grid gap-4 xl:contents">
            <div className="xl:order-none xl:col-start-3 xl:row-start-1">
              <Phone
                name={nameOf(persona, lang)}
                number={persona.phone}
                codes={replaying ? recorded : live}
                lang={lang}
              />
            </div>
            <div className="xl:col-start-2 xl:row-start-1">
              {replaying && <p className="mb-2 text-sm font-medium">{t.replaying}</p>}
              <Chat
                lang={lang}
                personaId={persona.id}
                groqKey={groqKey}
                replay={replaying ? chatSteps : undefined}
                handle={chat}
                onSession={setSession}
                onBusy={(b) => b && setSpent(true)}
                onKeyRejected={() => setGroqKey("")}
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
