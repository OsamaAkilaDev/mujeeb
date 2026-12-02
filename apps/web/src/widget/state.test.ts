import { expect, test } from "vitest";
import { type Action, digits, initial, numbers, parts, reduce } from "./state.ts";

const run = (...actions: Action[]) => actions.reduce(reduce, initial);
const customer = { type: "message", id: "1", role: "customer", text: "hi", citations: [] } as const;
const reply = {
  type: "message",
  id: "2",
  role: "assistant",
  text: "Hello",
  citations: [],
} as const;

test("deltas build one draft and the final message replaces it", () => {
  const mid = run(
    { type: "sent", text: "hi" },
    customer,
    { type: "delta", text: "Hel" },
    { type: "delta", text: "lo" },
  );
  expect(mid).toMatchObject({ pending: null, draft: "Hello" });
  const end = reduce(mid, reply);
  expect(end.draft).toBe("");
  expect(end.messages.map((m) => m.text)).toEqual(["hi", "Hello"]);
  expect(reduce(end, reply).messages).toHaveLength(2); // same id twice
});

test("history after a reconnect replaces everything, with no duplicates", () => {
  const s = run(
    { type: "sent", text: "hi" },
    customer,
    { type: "delta", text: "Hel" },
    {
      type: "history",
      status: "bot",
      messages: [customer, reply],
    },
  );
  expect(s).toMatchObject({ draft: "", pending: null, unsent: null });
  expect(s.messages.map((m) => m.id)).toEqual(["1", "2"]);
});

test("a message lost in a dropped connection comes back as unsent text", () => {
  const s = run({ type: "sent", text: "hi" }, { type: "history", status: "bot", messages: [] });
  expect(s).toMatchObject({ pending: null, unsent: "hi" });
});

test("busy gives the text back; a key rejected after saving does not", () => {
  expect(run({ type: "sent", text: "hi" }, { type: "busy" })).toMatchObject({
    busy: true,
    pending: null,
    unsent: "hi",
  });
  const s = run(
    { type: "sent", text: "hi" },
    customer,
    { type: "delta", text: "He" },
    {
      type: "error",
      code: "key_rejected",
    },
  );
  expect(s).toMatchObject({ unsent: null, draft: "", error: "key_rejected" });
});

test("markers become numbered sources; half-streamed ones stay hidden", () => {
  const c = [{ ref: "c3", chunkId: "x", title: "Roaming", snippet: "…" }];
  expect(parts("Yes [c3]. No [c9].", c)).toEqual(["Yes ", 1, ". No ", "."]);
  expect(parts("Yes [c", [])).toEqual(["Yes "]);
});

test("typed Arabic-Indic digits become 0-9, and dates are isolated so RTL can't reverse them", () => {
  expect(digits("رمزي ٣٦٣۷۸۸")).toBe("رمزي 363788");
  expect(numbers("فترة 2026-11 بمبلغ 206.25.")).toEqual([
    "فترة ",
    "2026-11",
    " بمبلغ ",
    "206.25",
    ".",
  ]);
});
