import { DeviceMobileIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { connect, type Session } from "../widget/socket.ts";
import type { Lang } from "../widget/strings.ts";
import { strings } from "./strings.ts";

/** The latest codes sent to this persona's phone, newest first. They outlive a remount of the chat. */
export function useCodes(session: Session | null) {
  const [box, setBox] = useState<{ id: string; codes: string[] }>({ id: "", codes: [] });
  const { id = "", token = "" } = session ?? {};
  useEffect(() => {
    if (!id) return;
    setBox((b) => (b.id === id ? b : { id, codes: [] }));
    const sock = connect({ id, token }, "phone", {
      event(e: { type: string; code?: string }) {
        // the phone socket also gets the chat's other events
        const { code } = e;
        if (e.type === "otp" && code)
          setBox((b) => ({ id, codes: [code, ...b.codes].slice(0, 3) }));
      },
    });
    return () => sock.close();
  }, [id, token]);
  return box.id === id ? box.codes : [];
}

/** A phone beside the chat on wide screens, a notification strip above it on narrow ones. */
export function Phone({
  name,
  number,
  codes,
  lang,
}: {
  name: string;
  number: string;
  codes: string[];
  lang: Lang;
}) {
  const t = strings[lang];
  return (
    <section
      aria-label={t.phone(name)}
      className="rounded-[20px] bg-solid p-2 xl:h-[500px] xl:rounded-[40px] xl:p-3"
    >
      <div className="flex min-h-full flex-col gap-2 rounded-[14px] bg-bg p-3 xl:h-full xl:rounded-[28px]">
        <p className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted xl:mb-4 xl:flex-col xl:gap-1 xl:pt-4 xl:text-center">
          <DeviceMobileIcon aria-hidden className="size-5" />
          <span>{t.phone(name)}</span>
          <bdi dir="ltr" className="whitespace-nowrap tabular-nums">
            {number.replace(/^(\+971)(\d{2})(\d{3})(\d{4})$/, "$1 $2 $3 $4")}
          </bdi>
        </p>
        <div aria-live="polite" className="grid gap-2">
          {codes.length === 0 && (
            <p className="text-[0.8125rem] text-muted xl:text-center">{t.noSms}</p>
          )}
          {codes.map((code, i) => (
            <div
              key={code}
              className={`sms flex items-center justify-between gap-3 rounded-control bg-surface px-3.5 py-3 text-[0.8125rem] leading-normal shadow-sm xl:block ${i ? "max-xl:hidden" : ""}`}
            >
              <span>
                <b className="block font-semibold">{t.sms}</b>
                {t.code}
              </span>
              <bdi
                dir="ltr"
                className="block w-fit text-[1.75rem] leading-snug font-semibold tracking-wide tabular-nums"
              >
                {code}
              </bdi>
            </div>
          ))}
        </div>
        <div aria-hidden className="ripples -m-3 mt-auto hidden flex-1 rounded-b-[28px] xl:block" />
      </div>
    </section>
  );
}
