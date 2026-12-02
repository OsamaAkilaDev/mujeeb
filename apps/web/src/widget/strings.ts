import type { ErrorCode } from "./state.ts";

export type Lang = "ar" | "en";

const en = {
  ai: "AI assistant",
  waiting_human: "Waiting for a person",
  human: "With a person",
  closed: "Chat closed",
  log: "Messages",
  connecting: "Connecting…",
  check: "Complete the check below to start.",
  placeholder: "Write a message",
  send: "Send",
  restart: "Start a new chat",
  close: "Close chat",
  open: "Open chat",
  offline: "Connection lost. Reconnecting…",
  typing: "Writing a reply…",
  you: "You",
  source: "Source",
  handed: "A person will take over this chat. The assistant won’t reply for now.",
  busy: "The demo has used today’s free messages.",
  errors: {
    try_again: "Something went wrong. Please send it again.",
    slow_down: "That was a lot at once. Wait a minute, then send it again.",
    key_rejected: "Groq didn’t accept that key. Check it and try again.",
    invalid_message: "That message couldn’t be sent.",
    start_failed: "The chat couldn’t start. Please send your message again.",
    too_many_chats: "You’ve started a lot of chats. Try again in an hour.",
    expired: "That chat ended. Send a message to start a new one.",
  } satisfies Record<ErrorCode, string>,
};

const ar: typeof en = {
  ai: "مساعد ذكاء اصطناعي",
  waiting_human: "بانتظار موظف",
  human: "مع موظف",
  closed: "المحادثة مغلقة",
  log: "الرسائل",
  connecting: "جارٍ الاتصال…",
  check: "أكمل التحقق أدناه للبدء.",
  placeholder: "اكتب رسالتك",
  send: "إرسال",
  restart: "بدء محادثة جديدة",
  close: "إغلاق المحادثة",
  open: "فتح المحادثة",
  offline: "انقطع الاتصال. نعيد المحاولة…",
  typing: "يكتب الرد…",
  you: "أنت",
  source: "المصدر",
  handed: "سيتابع موظف هذه المحادثة. لن يرد المساعد حالياً.",
  busy: "استُهلكت رسائل اليوم المجانية في هذا العرض.",
  errors: {
    try_again: "حدث خطأ. أرسل رسالتك مرة أخرى.",
    slow_down: "رسائل كثيرة في وقت قصير. انتظر دقيقة ثم أرسلها مرة أخرى.",
    key_rejected: "لم يقبل Groq هذا المفتاح. تأكد منه وحاول مرة أخرى.",
    invalid_message: "تعذّر إرسال هذه الرسالة.",
    start_failed: "تعذّر بدء المحادثة. أرسل رسالتك مرة أخرى.",
    too_many_chats: "بدأت محادثات كثيرة. حاول مرة أخرى بعد ساعة.",
    expired: "انتهت تلك المحادثة. أرسل رسالة لبدء محادثة جديدة.",
  },
};

export const strings: Record<Lang, typeof en> = { ar, en };
