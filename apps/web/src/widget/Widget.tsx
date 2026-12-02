import {
  ArrowCounterClockwiseIcon,
  BookOpenIcon,
  ChatCircleDotsIcon,
  PaperPlaneRightIcon,
  XIcon,
} from "@phosphor-icons/react";
import { type FormEvent, memo, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { connect, expired, type Session } from "./socket.ts";
import {
  type Action,
  digits,
  initial,
  MAX_CHARS,
  type Message,
  numbers,
  parts,
  reduce,
} from "./state.ts";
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
  /** The provider refused the visitor's own key. */
  onKeyRejected?(): void;
  /** Plays recorded events instead of opening a chat. `at` is milliseconds from the start. */
  replay?: readonly Step[];
  /** Text to start the composer with. */
  draft?: string;
};
export type Step = { at: number; event: Action };
export type Control = { key?: string; draft?(): string; ask?(text: string): void };
type Info = {
  agentName: Record<Lang, string>;
  disclosure: Record<Lang, string>;
  turnstileSitekey: string;
};

/** Dates and spaced phones are isolated, or RTL text would reorder "2026-11". */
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

const Bubble = memo(function Bubble({ m, lang }: { m: Message; lang: Lang }) {
  const [open, setOpen] = useState(0);
  const t = strings[lang];
  const source = m.citations[open - 1];
  const mine = m.role === "customer";
  return (
    <li className={mine ? "msg me" : "msg"}>
      {mine && <span className="sr">{t.you}: </span>}
      <p dir={/\p{L}/u.test(m.text) ? "auto" : undefined}>
        {(mine ? [m.text] : parts(m.text, m.citations)).map((p, i) =>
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
});

/** `box` is the light-DOM element Turnstile renders into, slotted above the composer. */
export function Widget({ o, control, box }: { o: Options; control: Control; box: HTMLElement }) {
  const { tenant, lang, personaId } = o;
  const t = strings[lang];
  const storeKey = `mujeeb:${tenant}:${personaId ?? ""}`;
  const [s, dispatch] = useReducer(reduce, initial);
  const [info, setInfo] = useState<Info>();
  // ready = the history arrived, so a message sent now can't be mistaken for a lost one
  const [link, setLink] = useState<"none" | "connecting" | "ready" | "lost">("none");
  const [shown, setShown] = useState(!!o.target);
  const [text, setText] = useState(o.draft ?? "");
  const [starting, setStarting] = useState<false | "quiet" | "check">(false);
  const socket = useRef<ReturnType<typeof connect>>(undefined);
  const gone = useRef(false);
  // the first message is on screen but not on a socket yet, so closing the widget would lose it
  const unposted = useRef(false);
  const log = useRef<HTMLOListElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const cb = useRef(o);
  cb.current = o;

  const post = useCallback(
    (text: string, nonce: string = crypto.randomUUID()) => {
      const groqKey = control.key ? { groqKey: control.key } : {};
      if (!socket.current?.send({ type: "message", text, nonce, ...groqKey })) return false;
      dispatch({ type: "sent", text, nonce });
      return true;
    },
    [control],
  );

  const drop = useCallback(
    (error?: "expired") => {
      socket.current?.close();
      socket.current = undefined;
      try {
        sessionStorage.removeItem(storeKey);
      } catch {}
      dispatch({ type: "reset", error });
      setLink("none");
      cb.current.onSession?.(null);
    },
    [storeKey],
  );

  const join = useCallback(
    (session: Session, opening?: { text: string; nonce: string }) => {
      cb.current.onSession?.(session);
      let first = opening;
      setLink("connecting");
      socket.current = connect(session, "chat", {
        online: (up) => setLink(up ? "connecting" : "lost"),
        expired: () => drop("expired"),
        event(e) {
          // the history, or the error that replaces it, is always the first event
          setLink("ready");
          if (!first) return dispatch(e);
          // a new chat: its history is empty and knows nothing of the message still on screen
          const { text, nonce } = first;
          if (!post(text, nonce)) return;
          first = undefined;
          unposted.current = false;
        },
      });
    },
    [drop, post],
  );

  const loadInfo = useCallback(async () => {
    const r = await fetch(`/v1/${tenant}`);
    if (!r.ok) throw new Error(String(r.status));
    const info: Info = await r.json();
    if (!gone.current) setInfo(info);
    return info;
  }, [tenant]);

  useEffect(() => {
    gone.current = false;
    loadInfo().catch(() => {}); // send() tries again
    const { replay } = cb.current;
    if (replay) {
      const timers = replay.map(({ at, event }) => setTimeout(() => dispatch(event), at));
      return () => {
        gone.current = true;
        timers.forEach(clearTimeout);
      };
    }
    try {
      const saved: Session | null = JSON.parse(sessionStorage.getItem(storeKey) ?? "null");
      if (saved && !expired(saved.token)) join(saved);
    } catch {}
    return () => {
      gone.current = true;
      socket.current?.close();
      socket.current = undefined;
    };
  }, [storeKey, join, loadInfo]);

  // braces: a host callback's return value must never become this effect's cleanup
  useEffect(() => {
    cb.current.onBusy?.(s.busy);
  }, [s.busy]);
  useEffect(() => {
    if (s.error === "key_rejected") cb.current.onKeyRejected?.();
  }, [s.error]);

  // text the server never saved goes back into the composer, before anything typed since
  useEffect(() => {
    if (s.unsent === null) return;
    const back = s.unsent;
    setText((now) => (now && now !== back ? `${back}\n${now}` : back));
    dispatch({ type: "taken" });
  }, [s.unsent]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when any of these change
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [s.messages, s.draft, s.pending, s.thinking, s.error, shown]);

  useEffect(() => {
    if (toggled.current) (shown ? input : launcher).current?.focus();
    toggled.current = false;
  }, [shown]);
  const toggle = (to: boolean) => {
    toggled.current = true;
    setShown(to);
  };

  const canSend = !s.pending && !starting && (link === "ready" || link === "none");

  async function send(raw: string) {
    const text = digits(raw.trim().slice(0, MAX_CHARS));
    const rest = raw.trim().slice(MAX_CHARS); // text given back can outgrow the box: never drop it
    if (!text || !canSend) return;
    if (socket.current) {
      if (post(text)) setText(rest);
      return;
    }
    const nonce = crypto.randomUUID();
    unposted.current = true;
    setStarting("quiet");
    setText(rest);
    dispatch({ type: "sent", text, nonce });
    try {
      const { turnstileSitekey } = info ?? (await loadInfo());
      if (gone.current) return;
      const token = await turnstileToken(box, turnstileSitekey, lang, () => setStarting("check"));
      if (gone.current) return;
      const r = await fetch(`/v1/${tenant}/conversations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "web", personaId, turnstileToken: token }),
      });
      if (r.status === 429) return dispatch({ type: "error", code: "too_many_chats", nonce });
      if (!r.ok) throw new Error(String(r.status));
      const session: Session = await r.json();
      if (gone.current) return;
      try {
        sessionStorage.setItem(storeKey, JSON.stringify(session));
      } catch {}
      join(session, { text, nonce });
    } catch {
      dispatch({ type: "error", code: "start_failed", nonce });
    } finally {
      setStarting(false);
    }
  }
  control.draft = () => [unposted.current && s.pending?.text, text].filter(Boolean).join("\n");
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
      <button
        ref={launcher}
        type="button"
        className="launch"
        aria-label={t.open}
        onClick={() => toggle(true)}
      >
        <ChatCircleDotsIcon aria-hidden />
      </button>
    );

  const notice =
    starting === "check"
      ? t.check
      : s.busy
        ? t.busy
        : s.error
          ? t.errors[s.error]
          : link === "lost"
            ? t.offline
            : link === "connecting" && !s.pending
              ? t.connecting
              : "";
  return (
    <section
      className={o.target ? "chat" : "chat float"}
      aria-label={info?.agentName[lang] ?? t.ai}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && !o.target) toggle(false);
      }}
    >
      <header>
        <span className="ripple" aria-hidden />
        <div>
          <b>{info?.agentName[lang] ?? "\u00a0"}</b>
          <small>{s.status === "bot" ? t.ai : t[s.status]}</small>
        </div>
        {link !== "none" && (
          <button
            type="button"
            className="icon"
            aria-label={t.restart}
            title={t.restart}
            onClick={() => {
              drop();
              input.current?.focus();
            }}
          >
            <ArrowCounterClockwiseIcon aria-hidden />
          </button>
        )}
        {!o.target && (
          <button type="button" className="icon" aria-label={t.close} onClick={() => toggle(false)}>
            <XIcon aria-hidden />
          </button>
        )}
      </header>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area must be reachable by keyboard */}
      <ol className="log" ref={log} tabIndex={0} aria-label={t.log}>
        {info && <li className="msg disclosure">{info.disclosure[lang]}</li>}
        {s.messages.map((m) => (
          <Bubble key={m.id} m={m} lang={lang} />
        ))}
        {s.draft && (
          <li className="msg" aria-hidden>
            <p dir="auto">
              <Text>{parts(s.draft, []).join("")}</Text>
            </p>
          </li>
        )}
        {s.pending && (
          <li className="msg me pending">
            <p dir={/\p{L}/u.test(s.pending.text) ? "auto" : undefined}>
              <Text>{s.pending.text}</Text>
            </p>
          </li>
        )}
        {(s.thinking || s.pending) && !s.draft && starting !== "check" && s.status === "bot" && (
          <li className="typing">
            <i />
            <i />
            <i />
            <span className="sr">{t.typing}</span>
          </li>
        )}
        {(s.status === "waiting_human" || s.status === "human") && (
          <li className="handed">{t.handed}</li>
        )}
      </ol>
      {/* each finished reply is announced once: never per token, never from history */}
      <div className="sr" aria-live="polite">
        {s.news && <p key={s.news.id}>{s.news.text.replace(/\[c\d+\]/g, "")}</p>}
      </div>
      <footer hidden={!!o.replay}>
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
            maxLength={MAX_CHARS}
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
            disabled={!text.trim() || !canSend}
          >
            <PaperPlaneRightIcon aria-hidden />
          </button>
        </form>
      </footer>
    </section>
  );
}
