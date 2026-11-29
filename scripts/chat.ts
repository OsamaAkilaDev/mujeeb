// `pnpm chat <tenant> [phone]`: a terminal client for the local engine (run `pnpm dev` first).
// Opens the chat socket and the demo phone socket (the only one that receives OTP codes).
import { createInterface } from "node:readline";

const [tenant, phone] = process.argv.slice(2);
if (!tenant) {
  console.error("usage: pnpm chat <tenant> [phone]");
  process.exit(1);
}
const base = process.env.ENGINE_URL ?? "http://127.0.0.1:8787";

const res = await fetch(`${base}/v1/${tenant}/conversations`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ channel: "web" }),
});
if (res.status !== 201) {
  console.error(`create failed: ${res.status} ${await res.text()}`);
  process.exit(1);
}
const { id, token } = (await res.json()) as { id: string; token: string };

const open = (role: "chat" | "phone") =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(
      `${base.replace("http", "ws")}/conversations/${id}/ws?token=${token}&role=${role}`,
    );
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error(`${role} socket failed`)), { once: true });
  });
const [chat, phoneSocket] = await Promise.all([open("chat"), open("phone")]);

let streaming = false;
chat.addEventListener("message", (e) => {
  const ev = JSON.parse(String(e.data));
  if (ev.type === "delta") {
    if (!streaming) process.stdout.write("bot> ");
    streaming = true;
    process.stdout.write(ev.text);
  } else if (ev.type === "message" && ev.role === "assistant") {
    if (!streaming) process.stdout.write(`bot> ${ev.text}`);
    const refs = ev.citations?.length ? `  [sources: ${ev.citations.join(", ")}]` : "";
    console.log(refs);
    streaming = false;
  } else if (ev.type === "status") console.log(`[status] ${ev.status}`);
  else if (ev.type === "error") console.log(`[error] ${ev.error}`);
});
phoneSocket.addEventListener("message", (e) => {
  const ev = JSON.parse(String(e.data));
  if (ev.type === "otp") console.log(`[demo phone] code: ${ev.code}`);
});

console.log(`conversation ${id} on ${tenant}. Type a message; Ctrl+C to quit.`);
if (phone) console.log(`hint: when asked to verify, give the phone ${phone}, then the code.`);
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (text) chat.send(JSON.stringify({ type: "message", text }));
});
rl.on("close", () => process.exit(0));
