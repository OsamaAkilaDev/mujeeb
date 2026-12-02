import arabic from "@fontsource-variable/alexandria/files/alexandria-arabic-wght-normal.woff2?url";
import latin from "@fontsource-variable/alexandria/files/alexandria-latin-wght-normal.woff2?url";
import { createRoot } from "react-dom/client";
import { type Control, type Options, Widget } from "./Widget.tsx";
import css from "./widget.css?inline";

// @font-face only works at document level, so the faces can't live in the shadow root.
const face = (url: string, range: string) =>
  `@font-face{font-family:"Alexandria Variable";src:url(${url}) format("woff2");font-weight:100 900;font-display:swap;unicode-range:${range}}`;
const FACES =
  face(arabic, "U+0600-06FF,U+0750-077F,U+200C-200E,U+FB50-FDFF,U+FE70-FEFC") +
  face(latin, "U+0000-00FF,U+2000-206F,U+20AC,U+2122");

/** Mounts the chat in its own Shadow DOM. Same origin as the engine only, for now. */
export function mount(o: Options) {
  if (!document.getElementById("mujeeb-fonts")) {
    const s = document.createElement("style");
    s.id = "mujeeb-fonts";
    s.textContent = FACES;
    document.head.append(s);
  }
  const host = document.createElement("div");
  if (o.target) host.style.height = "100%";
  const box = document.createElement("div");
  box.slot = "turnstile"; // stays in light DOM: Turnstile inside a shadow root is unverified
  host.append(box);
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = css;
  const root = document.createElement("div");
  root.className = "root";
  root.lang = o.lang;
  root.dir = o.lang === "ar" ? "rtl" : "ltr";
  shadow.append(style, root);
  (o.target ?? document.body).append(host);
  const control: Control = {};
  const app = createRoot(root);
  app.render(<Widget o={o} control={control} box={box} />);
  return {
    /** A visitor's own Groq key: kept in this object only, sent with each message, never stored. */
    setKey(key: string | undefined) {
      control.key = key || undefined;
    },
    /** Puts a suggested question in the composer. */
    ask: (text: string) => control.ask?.(text),
    /** What is typed or still on its way to a socket. */
    draft: () => control.draft?.() ?? "",
    close() {
      app.unmount();
      host.remove();
    },
  };
}

declare global {
  interface Window {
    Mujeeb?: { mount: typeof mount };
  }
}
window.Mujeeb = { mount };
