import { type RefObject, useEffect, useRef } from "react";
import { mount } from "../widget/main.tsx";
import type { Session } from "../widget/socket.ts";
import type { Lang } from "../widget/strings.ts";
import type { Step } from "../widget/Widget.tsx";

export type ChatHandle = ReturnType<typeof mount>;

/** The real widget, mounted into the page. A new persona, language or replay is a new mount. */
export function Chat({
  lang,
  personaId,
  groqKey,
  replay,
  handle,
  onSession,
  onBusy,
  onKeyRejected,
}: {
  lang: Lang;
  personaId: string;
  groqKey: string;
  replay?: readonly Step[];
  handle: RefObject<ChatHandle | null>;
  onSession(s: Session | null): void;
  onBusy(b: boolean): void;
  onKeyRejected(): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const draft = useRef(""); // typed text survives a language, persona or replay switch
  const on = useRef({ onSession, onBusy, onKeyRejected });
  on.current = { onSession, onBusy, onKeyRejected };
  useEffect(() => {
    if (!box.current) return;
    const chat = mount({
      tenant: "rimal",
      lang,
      personaId,
      replay,
      draft: replay ? "" : draft.current,
      target: box.current,
      onSession: (s) => on.current.onSession(s),
      onBusy: (b) => on.current.onBusy(b),
      onKeyRejected: () => on.current.onKeyRejected(),
    });
    handle.current = chat;
    return () => {
      handle.current = null;
      if (!replay) draft.current = chat.draft();
      on.current.onSession(null);
      // React can't unmount another root while it is rendering this one
      queueMicrotask(() => chat.close());
    };
  }, [lang, personaId, replay, handle]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every new mount needs the key again
  useEffect(() => {
    handle.current?.setKey(groqKey);
  }, [groqKey, lang, personaId, replay, handle]);
  return (
    <div
      ref={box}
      className="h-[min(680px,calc(100dvh-180px))] min-h-[380px] xl:h-[min(680px,calc(100dvh-104px))]"
    />
  );
}
