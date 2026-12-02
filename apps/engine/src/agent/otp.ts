import { type Prisma, scoped } from "@mujeeb/db";
import type { ActionResult, TurnCtx } from "../actions/gate.ts";
import { mask } from "../actions/mask.ts";
import type { Deps } from "../deps.ts";
import { asciiDigits, sha256 } from "../util.ts";

const EXPIRY_MS = 5 * 60_000;
const LOCK_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;

type Pending = { customerId: string | null; codeHash: string; expiresAt: number; attempts: number };

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** "05X…", "009715…", "9715…" and "+9715…" all become "+9715…". */
export function normalizePhone(raw: string) {
  const p = asciiDigits(raw).replace(/[\s\-()]/g, "");
  if (p.startsWith("+")) return p;
  if (p.startsWith("00")) return `+${p.slice(2)}`;
  if (p.startsWith("0")) return `+971${p.slice(1)}`;
  return `+${p}`;
}

const sixDigits = () =>
  String((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 1_000_000).padStart(6, "0");

/** The verify_customer tool. Pending OTP lives in DO storage so it survives hibernation. */
export async function verifyCustomer(
  deps: Deps,
  ctx: TurnCtx,
  input: { phone?: string; code?: string },
): Promise<ActionResult> {
  const db = scoped(deps.db, ctx.tenantId);
  const now = Date.now();
  const result = async (
    status: "ok" | "refused",
    message: string,
    data?: Record<string, unknown>,
  ): Promise<ActionResult> => {
    await db.recordActionCall({
      id: crypto.randomUUID(),
      conversationId: ctx.conversationId,
      actionName: "verify_customer",
      // never the code
      input: mask({
        phone: input.phone && normalizePhone(input.phone),
        codeSubmitted: input.code !== undefined,
      }) as Prisma.InputJsonValue,
      status,
      reason: status === "refused" ? message : undefined,
    });
    return { status, message, data };
  };
  const refuse = (m: string) => result("refused", m);

  if (ctx.verifiedCustomer) return result("ok", "already verified");

  const lockedUntil = (await db.conversationOtp(ctx.conversationId))?.otpLockedUntil;
  if (lockedUntil && lockedUntil.getTime() > now) {
    return refuse("Too many wrong codes. Try again in 15 minutes, or ask for a human agent.");
  }

  const pending = await ctx.storage.get<Pending>("otp");

  if (input.code === undefined) {
    if (!input.phone) return refuse("Provide the phone number on file.");
    const customer = await db.findCustomerByIdentity("phone", normalizePhone(input.phone));
    const code = sixDigits();
    await ctx.storage.put<Pending>("otp", {
      customerId: customer?.id ?? null,
      // unknown phone: unguessable hash, so attempts are still counted and always fail
      codeHash: customer
        ? await sha256(`${ctx.conversationId}:${code}`)
        : hex(crypto.getRandomValues(new Uint8Array(32))),
      expiresAt: now + EXPIRY_MS,
      attempts: pending?.attempts ?? 0, // a new code never resets the brute-force count
    });
    const reply = await result("ok", "code sent to the number on file");
    if (customer) deps.emit({ type: "otp", phone: normalizePhone(input.phone), code }); // persist, then broadcast
    return reply;
  }

  if (!pending) return refuse("No code requested. Ask for the phone number and send a code first.");
  // ponytail: expired entry is kept (not deleted) so its attempts carry into the next request.
  if (now > pending.expiresAt) return refuse("The code expired. Request a new one.");

  const given = enc.encode(await sha256(`${ctx.conversationId}:${asciiDigits(input.code).trim()}`));
  const want = enc.encode(pending.codeHash);
  const match =
    pending.customerId !== null &&
    given.byteLength === want.byteLength &&
    crypto.subtle.timingSafeEqual(given, want);

  if (!match) {
    const attempts = pending.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await db.lockOtp(ctx.conversationId, new Date(now + LOCK_MS));
      await ctx.storage.delete("otp");
      return refuse("Too many wrong codes. Try again in 15 minutes, or ask for a human agent.");
    }
    await ctx.storage.put<Pending>("otp", { ...pending, attempts });
    return refuse("That code is wrong.");
  }

  const customer = await db.findCustomer(pending.customerId as string);
  if (!customer?.telcoCustomerId) return refuse("That code is wrong.");
  await db.markVerified(ctx.conversationId, customer.id);
  await ctx.storage.delete("otp");
  ctx.verifiedCustomer = {
    id: customer.id,
    telcoCustomerId: customer.telcoCustomerId,
    name: customer.name,
  };
  return result("ok", `verified: ${customer.name.split(" ")[0]}`);
}
