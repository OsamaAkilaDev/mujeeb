// `pnpm chat <tenant> [persona]`: a terminal client for the local engine (run `pnpm dev` first).
// `persona` is a demo persona's first name (e.g. fatima). With one, it also opens the demo phone
// socket, the only one that receives that persona's OTP codes.
// RECORD=<file> also writes the events as a replay for the demo page (no token, no key).
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [tenant, personaName] = process.argv.slice(2);
if (!tenant) {
  console.error("usage: pnpm chat <tenant> [persona]");
  process.exit(1);
}
const base = process.env.ENGINE_URL ?? "http://127.0.0.1:8787";

let persona: { id: string; name: string; phone: string } | undefined;
if (personaName) {
  const info = await fetch(`${base}/v1/${tenant}`);
  if (!info.ok) {
    console.error(`tenant lookup failed: ${info.status}`);
    process.exit(1);
  }
  const { personas } = (await info.json()) as { personas: NonNullable<typeof persona>[] };
  persona = personas.find((p) => p.name.split(" ")[0]?.toLowerCase() === personaName.toLowerCase());
  if (!persona) {
    console.error(
      `no persona "${personaName}". Try: ${personas.map((p) => p.name.split(" ")[0]).join(", ")}`,
    );
    process.exit(1);
  }
}

const res = await fetch(`${base}/v1/${tenant}/conversations`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  // the local always-pass Turnstile secret accepts any token
  body: JSON.stringify({
    channel: "web",
    personaId: persona?.id,
    turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
  }),
});
if (res.status !== 201) {
  console.error(`create failed: ${res.status} ${await res.text()}`);
  process.exit(1);
}
const { id, token } = (await res.json()) as { id: string; token: string };

const open = (role: "chat" | "phone") =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/conversations/${id}/ws?role=${role}`, [
      "mujeeb",
      token,
    ]);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error(`${role} socket failed`)), { once: true });
  });
const chat = await open("chat");
const phoneSocket = persona ? await open("phone") : undefined;

// Gaps over 2.5 s are shortened, and each new question waits 3 s more, to leave time to read.
const steps: { at: number; event: Record<string, unknown> }[] = [];
let last = 0;
let at = 0;
const record = ({ nonce: _, phone: __, ...event }: Record<string, unknown>) => {
  const now = Date.now();
  at += last ? Math.min(now - last, 2500) : 500;
  last = now;
  if (event.role === "customer" && steps.length > 1) at += 3000;
  steps.push({ at, event });
};

let streaming = false;
chat.addEventListener("message", (e) => {
  const ev = JSON.parse(String(e.data));
  record(ev);
  if (ev.type === "delta") {
    if (!streaming) process.stdout.write("bot> ");
    streaming = true;
    process.stdout.write(ev.text);
  } else if (ev.type === "message" && ev.role === "assistant") {
    if (!streaming) process.stdout.write(`bot> ${ev.text}`);
    const refs = ev.citations?.length
      ? `  [sources: ${ev.citations.map((c: { title: string }) => c.title).join(", ")}]`
      : "";
    console.log(refs);
    streaming = false;
  } else if (ev.type === "status") console.log(`[status] ${ev.status}`);
  else if (ev.type === "error") console.log(`[error] ${ev.code}`);
});
phoneSocket?.addEventListener("message", (e) => {
  const ev = JSON.parse(String(e.data));
  if (ev.type !== "otp") return;
  record(ev);
  console.log(`[demo phone] code: ${ev.code}`);
});

console.log(`conversation ${id} on ${tenant}. Type a message; Ctrl+D to quit.`);
if (persona)
  console.log(`hint: when asked to verify, give the phone ${persona.phone}, then the code.`);
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (text) chat.send(JSON.stringify({ type: "message", text }));
});
rl.on("close", () => {
  if (process.env.RECORD)
    writeFileSync(
      process.env.RECORD,
      `${JSON.stringify({ persona: persona?.name.split(" ")[0] ?? "", steps }, null, 1)}
`,
    );
  process.exit(0);
});
