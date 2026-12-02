import {
  ArrowCounterClockwiseIcon,
  BookOpenIcon,
  ChatCircleDotsIcon,
  PaperPlaneRightIcon,
  XIcon,
} from "@phosphor-icons/react";
import { type FormEvent, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { connect, expired, type Session } from "./socket.ts";
import { digits, initial, type Message, numbers, parts, reduce } from "./state.ts";
import { type Lang, strings } from "./strings.ts";
import { turnstileToken } from "./turnstile.ts";

export type Options = {
  tenant: string;
  lang: Lang;
  personaId?: string;
  /** Where to render. Without it the chat floats in the page corner behind a launcher. */
  target?: HTMLElement;
  onSession?(session: Session | null): void;
  onBusy?(busy: boolean): void;
};
export type Control = { key?: string; ask?(text: string): void };
type Info = {
  agentName: Record<Lang, string>;
  disclosure: Record<Lang, string>;
  turnstileSitekey: string;
};

/** Numbers, dates and phones are isolated, or RTL text would reorder "2026-11". */
const Text = ({ children }: { children: string }) =>
  numbers(children).map((p, i) =>
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one string
      <bdi key={i} dir="ltr">
        {p}
      </bdi>
    ) : (
      p
    ),
  );

function Bubble({ m, lang }: { m: Message; lang: Lang }) {
  const [open, setOpen] = useState(0);
  const t = strings[lang];
  const source = m.citations[open - 1];
  const mine = m.role === "customer";
  return (
    <li className={mine ? "msg me" : "msg"}>
      {mine && <span className="sr">{t.you}: </span>}
      <p dir={/\p{L}/u.test(m.text) ? "auto" : undefined}>
        {parts(m.text, m.citations).map((p, i) =>
          typeof p === "string" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a saved message never reorder
            <Text key={i}>{p}</Text>
          ) : (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a saved message never reorder
              key={i}
              type="button"
              className="ref"
              aria-expanded={open === p}
              aria-label={`${t.source} ${p}: ${m.citations[p - 1]?.title}`}
              onClick={() => setOpen(open === p ? 0 : p)}
            >
              {p}
            </button>
          ),
        )}
      </p>
      {source && (
        <div className="source" dir="auto">
          <BookOpenIcon aria-hidden />
          <div>
            <b>{source.title}</b>
            <p>{source.snippet}…</p>
          </div>
        </div>
      )}
    </li>
  );
}

/** `box` is the light-DOM element Turnstile renders into, slotted above the composer. */
export function Widget({ o, control, box }: { o: Options; control: Control; box: HTMLElement }) {
  const { tenant, lang, personaId } = o;
  const t = strings[lang];
  const storeKey = `mujeeb:${tenant}:${personaId ?? ""}`;
  const [s, dispatch] = useReducer(reduce, initial);
  const [info, setInfo] = useState<Info>();
  const [online, setOnline] = useState(true);
  const [shown, setShown] = useState(!!o.target);
  const [text, setText] = useState("");
  const [starting, setStarting] = useState(false);
  const socket = useRef<ReturnType<typeof connect>>(undefined);
  const first = useRef<string>(undefined);
  const log = useRef<HTMLOListElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const cb = useRef(o);
  cb.current = o;

  const payload = useCallback(
    (text: string) => ({
      type: "message",
      text,
      ...(control.key ? { groqKey: control.key } : {}),
    }),
    [control],
  );

  const drop = useCallback(() => {
    socket.current?.close();
    socket.current = undefined;
    try {
      sessionStorage.removeItem(storeKey);
    } catch {}
    dispatch({ type: "reset" });
    setOnline(true);
    cb.current.onSession?.(null);
  }, [storeKey]);

  const join = useCallback(
    (session: Session) => {
      cb.current.onSession?.(session);
      const sock = connect(session, "chat", {
        online: setOnline,
        expired: drop,
        event(e) {
          dispatch(e);
          // the first message waits for the (empty) history, so it can't be mistaken for a lost one
          if (e.type === "history" && first.current !== undefined) {
            const text = first.current;
            first.current = undefined;
            dispatch({ type: "sent", text });
            sock.send(payload(text));
          }
        },
      });
      socket.current = sock;
    },
    [drop, payload],
  );

  useEffect(() => {
    fetch(`/v1/${tenant}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setInfo)
      .catch(() => dispatch({ type: "error", code: "start_failed" }));
    try {
      const saved: Session | null = JSON.parse(sessionStorage.getItem(storeKey) ?? "null");
      if (saved && !expired(saved.token)) join(saved);
    } catch {}
    return () => {
      socket.current?.close();
      socket.current = undefined;
    };
  }, [tenant, storeKey, join]);

  useEffect(() => cb.current.onBusy?.(s.busy), [s.busy]);

  // text the server never saved goes back into the composer
  useEffect(() => {
    if (s.unsent === null) return;
    const back = s.unsent;
    setText((now) => now || back);
    dispatch({ type: "taken" });
  }, [s.unsent]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when any of these change
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [s.messages, s.draft, s.pending, s.thinking, s.error, shown]);

  async function send(raw: string) {
    const text = digits(raw.trim().slice(0, 4000));
    if (!text || s.pending !== null || starting) return;
    if (socket.current) {
      if (!socket.current.send(payload(text))) return; // offline: the text stays in the composer
      dispatch({ type: "sent", text });
      return setText("");
    }
    if (!info) return;
    setStarting(true);
    setText("");
    dispatch({ type: "sent", text });
    try {
      const token = await turnstileToken(box, info.turnstileSitekey, lang);
      const r = await fetch(`/v1/${tenant}/conversations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "web", personaId, turnstileToken: token }),
      });
      if (r.status === 429) return dispatch({ type: "error", code: "slow_down" });
      if (!r.ok) throw new Error(String(r.status));
      const session: Session = await r.json();
      try {
        sessionStorage.setItem(storeKey, JSON.stringify(session));
      } catch {}
      first.current = text;
      join(session);
    } catch {
      dispatch({ type: "error", code: "start_failed" });
    } finally {
      setStarting(false);
    }
  }
  control.ask = (q) => {
    setText(q);
    input.current?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };

  if (!shown)
    return (
      <button type="button" className="launch" aria-label={t.open} onClick={() => setShown(true)}>
        <ChatCircleDotsIcon aria-hidden />
      </button>
    );

  const last = s.messages.at(-1);
  const notice = s.busy ? t.busy : s.error ? t.errors[s.error] : online ? "" : t.offline;
  return (
    <section
      className={o.target ? "chat" : "chat float"}
      dir={lang === "ar" ? "rtl" : "ltr"}
      lang={lang}
      aria-label={info?.agentName[lang] ?? t.ai}
    >
      <header>
        <span className="ripple" aria-hidden />
        <div>
          <b>{info?.agentName[lang] ?? " "}</b>
          <small>{s.status === "bot" ? t.ai : t.human}</small>
        </div>
        {s.messages.length > 0 && (
          <button
            type="button"
            className="icon"
            aria-label={t.restart}
            title={t.restart}
            onClick={drop}
          >
            <ArrowCounterClockwiseIcon aria-hidden />
          </button>
        )}
        {!o.target && (
          <button
            type="button"
            className="icon"
            aria-label={t.close}
            onClick={() => setShown(false)}
          >
            <XIcon aria-hidden />
          </button>
        )}
      </header>
      <ol className="log" ref={log} tabIndex={-1}>
        {info && <li className="msg disclosure">{info.disclosure[lang]}</li>}
        {s.messages.map((m) => (
          <Bubble key={m.id} m={m} lang={lang} />
        ))}
        {s.pending !== null && (
          <li className="msg me pending">
            <p dir={/\p{L}/u.test(s.pending) ? "auto" : undefined}>
              <Text>{s.pending}</Text>
            </p>
          </li>
        )}
        {s.draft && (
          <li className="msg" aria-hidden>
            <p dir="auto">
              <Text>{parts(s.draft, []).join("")}</Text>
            </p>
          </li>
        )}
        {s.thinking && !s.draft && (
          <li className="typing">
            <i />
            <i />
            <i />
            <span className="sr">{t.typing}</span>
          </li>
        )}
        {s.status !== "bot" && <li className="handed">{t.handed}</li>}
      </ol>
      {/* announced once per finished reply, never per token */}
      <p className="sr" aria-live="polite">
        {last && last.role !== "customer" ? last.text.replace(/\[c\d+\]/g, "") : ""}
      </p>
      <footer>
        <slot name="turnstile" />
        <p className="notice" role="status">
          {notice}
        </p>
        <form onSubmit={submit}>
          <textarea
            ref={input}
            rows={1}
            dir="auto"
            value={text}
            maxLength={4000}
            aria-label={t.placeholder}
            placeholder={t.placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send(text);
            }}
          />
          <button
            type="submit"
            className="send"
            aria-label={t.send}
            disabled={!text.trim() || s.pending !== null || starting || !online}
          >
            <PaperPlaneRightIcon aria-hidden />
          </button>
        </form>
      </footer>
    </section>
  );
}
