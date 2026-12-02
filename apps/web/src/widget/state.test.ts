import { expect, test } from "vitest";
import { type Action, digits, initial, type Message, numbers, parts, reduce } from "./state.ts";

const run = (...actions: Action[]) => actions.reduce(reduce, initial);
const msg = (id: string, role: Message["role"], text: string, nonce?: string) =>
  ({ type: "message", id, role, text, citations: [], nonce }) as const;
const sent = (text: string, nonce = "n1") => ({ type: "sent", text, nonce }) as const;
const history = (messages: Message[], extra = {}) =>
  ({
    type: "history",
    status: "bot",
    messages,
    running: false,
    waiting: [],
    saved: [],
    ...extra,
  }) as const;
const hi = msg("1", "customer", "hi", "n1");
const hello = msg("2", "assistant", "Hello");

test("deltas build one draft and the final message replaces it", () => {
  const mid = run(sent("hi"), hi, { type: "delta", text: "Hel" }, { type: "delta", text: "lo" });
  expect(mid).toMatchObject({ pending: null, draft: "Hello" });
  const end = reduce(mid, hello);
  expect(end).toMatchObject({ draft: "", thinking: false });
  expect(reduce(end, hello).messages.map((m) => m.text)).toEqual(["hi", "Hello"]);
});

test("history replaces everything, and only says a reply is coming while a turn runs", () => {
  const s = run(sent("hi"), hi, { type: "delta", text: "Hel" });
  expect(reduce(s, history([hi, hello]))).toMatchObject({
    draft: "",
    unsent: null,
    thinking: false,
  });
  expect(reduce(s, history([hi])).thinking).toBe(false); // the turn died with the engine
  expect(reduce(s, history([hi], { running: true })).thinking).toBe(true);
});

test("after a reconnect a message is kept, dropped or given back by what became of it", () => {
  const before = run(history([msg("0", "customer", "yes"), hello]), sent("yes"));
  // same text as an earlier message, but this one never arrived
  expect(reduce(before, history(before.messages))).toMatchObject({ pending: null, unsent: "yes" });
  expect(reduce(before, history(before.messages, { waiting: ["n1"] })).pending?.text).toBe("yes");
  expect(reduce(before, history(before.messages, { saved: ["n1"] }))).toMatchObject({
    pending: null,
    unsent: null,
  });
  // engine restarted and forgot the nonce: a new row with the text means it was saved
  expect(reduce(before, history([...before.messages, msg("9", "customer", "yes")])).unsent).toBe(
    null,
  );
});

test("events of other messages never settle this one", () => {
  const s = run(msg("1", "customer", "A", "other"), sent("B"), {
    type: "error",
    code: "try_again",
    nonce: "other",
  });
  expect(s).toMatchObject({ pending: { text: "B" }, unsent: null, error: "try_again" });
  expect(reduce(s, msg("3", "customer", "C", "tab2")).pending?.text).toBe("B");
});

test("a refusal gives the text back and leaves another reply streaming", () => {
  const s = run(msg("1", "customer", "A", "x"), { type: "delta", text: "He" }, sent("B"), {
    type: "busy",
    nonce: "n1",
  });
  expect(s).toMatchObject({ busy: true, pending: null, unsent: "B", draft: "He", thinking: true });
  const saved = run(
    sent("hi"),
    hi,
    { type: "delta", text: "He" },
    { type: "error", code: "key_rejected", nonce: "n1" },
  );
  expect(saved).toMatchObject({ unsent: null, draft: "", thinking: false, error: "key_rejected" });
});

test("markers become numbered sources; half-streamed ones stay hidden", () => {
  const c = [{ ref: "c3", chunkId: "x", title: "Roaming", snippet: "…" }];
  expect(parts("Yes [c3]. No [c9].", c)).toEqual(["Yes ", 1, ". No ", "."]);
  expect(parts("Yes [c", [])).toEqual(["Yes "]);
});

test("typed Arabic-Indic numbers become 0-9", () => {
  expect(digits("رمزي ٣٦٣۷۸۸ ومبلغ ١٬٤١٢٫٥٠")).toBe("رمزي 363788 ومبلغ 1,412.50");
});

test("only dates, ranges and phones are isolated, whole; numbers stuck to Latin words are not", () => {
  const isolated = (s: string) => numbers(s).filter((_, i) => i % 2);
  const text =
    "فترة 2026-11 الساعة 10:30. من 1,200-1,500 درهم، 1.5-2 جيجا، +971 50 123 4567 أو 050 123 4567 أو 800 123 456";
  expect(isolated(text)).toEqual([
    "2026-11",
    "10:30",
    "1,200-1,500",
    "1.5-2",
    "+971 50 123 4567",
    "050 123 4567",
    "800 123 456",
  ]);
  expect(numbers(text).join("")).toBe(text);
  expect(
    isolated(
      "باقة 5G وجهاز S24 و iPhone 15 وتذكرة TKT-1024 و TKT-2026-11-05 بمبلغ AED 1,200-1,500 أو 206.25 درهم، 10-20GB",
    ),
  ).toEqual([]);
});

test("a Latin word after a space doesn't stop isolation, and neighbours stay separate", () => {
  const isolated = (s: string) => numbers(s).filter((_, i) => i % 2);
  expect(isolated("من 10-20 GB على +971 50 123 4567 WhatsApp")).toEqual([
    "10-20",
    "+971 50 123 4567",
  ]);
  expect(isolated("050 123 4567, 050 765 4321 ثم 050 111 2233 10:30")).toEqual([
    "050 123 4567",
    "050 765 4321",
    "050 111 2233",
    "10:30",
  ]);
  expect(isolated("5 10 20 30 40 50 60 و 2026 1500")).toEqual([]);
});

test("a hostile message can't freeze the page", () => {
  const t0 = performance.now();
  for (const s of ["1-", "01-", "1 ", "+1 ", "1.-"]) numbers(`${s.repeat(4000 / s.length)}G`);
  expect(performance.now() - t0).toBeLessThan(100);
});

test("a message can't stay pending: failed history and relayed refusals settle it", () => {
  const s = run(msg("1", "customer", "A", "x"), sent("B"));
  expect(reduce(s, { type: "error", code: "try_again", history: "failed" })).toMatchObject({
    pending: null,
    unsent: "B",
    thinking: false,
  });
  expect(reduce(s, { type: "busy", nonce: "n1", relayed: true })).toMatchObject({
    unsent: "B",
    busy: true,
  });
  // another tab's refusal isn't this visitor's problem, but nothing is running any more
  expect(reduce(s, { type: "busy", nonce: "zz", relayed: true })).toMatchObject({
    pending: { text: "B" },
    busy: false,
    thinking: false,
  });
  // the reply is already in the history, so no typing dots
  expect(reduce(s, history([hi, hello], { running: true })).thinking).toBe(false);
});
