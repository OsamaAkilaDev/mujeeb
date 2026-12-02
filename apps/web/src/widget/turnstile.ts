type Turnstile = {
  render(el: HTMLElement, o: Record<string, unknown>): string;
  remove(id: string): void;
};
const api = () => (window as unknown as { turnstile?: Turnstile }).turnstile;
const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let loading: Promise<void> | undefined;
const load = () => {
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SRC;
    s.onload = () => resolve();
    s.onerror = () => {
      if (api()) return;
      loading = undefined;
      s.remove();
      reject(new Error("turnstile blocked"));
    };
    setTimeout(s.onerror, 20_000); // a stalled load; harmless once loaded
    document.head.append(s);
  });
  return loading;
};

/** One single-use token. `onAsk` runs when the visitor has to click something. `box` must be in light DOM; it stays empty unless a check needs a click. */
export async function turnstileToken(
  box: HTMLElement,
  sitekey: string,
  language: string,
  onAsk: () => void,
) {
  await load();
  const t = api();
  if (!t) throw new Error("turnstile missing");
  let id = "";
  try {
    return await new Promise<string>((resolve, reject) => {
      id = t.render(box, {
        sitekey,
        language,
        appearance: "interaction-only",
        callback: resolve,
        size: box.clientWidth < 310 ? "compact" : "normal",
        "error-callback": () => reject(new Error("turnstile failed")),
        "timeout-callback": () => reject(new Error("turnstile timed out")),
        "unsupported-callback": () => reject(new Error("turnstile unsupported")),
        "before-interactive-callback": onAsk,
      });
      setTimeout(() => reject(new Error("turnstile unfinished")), 120_000);
    });
  } finally {
    if (id) t.remove(id);
  }
}
