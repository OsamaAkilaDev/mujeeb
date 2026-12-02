import { DurableObject } from "cloudflare:workers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Every public-demo limit, in one place. */
export const LIMIT = {
  conversationsPerIp: { limit: 10, windowMs: HOUR },
  turnsPerIp: { limit: 6, windowMs: 60_000 },
  // The two daily limits on our keys reset at 00:00 UTC. `tokens` caps what the turns really used.
  turnsPerIpDay: { limit: 20, windowMs: DAY, tokens: 150_000 }, // one visitor can't drain the shared budget
  turnsShared: { limit: 80, windowMs: DAY, tokens: 800_000 }, // one budget for all tenants: they share our keys
  keyedTurnsPerIpDay: { limit: 200, windowMs: DAY }, // on the visitor's own key, instead of the two daily limits above
  waitingTurns: 2, // besides the one running
  toolCallsPerTurn: 8,
  messageChars: 1000, // the widget's MAX_CHARS is the same
  historyChars: 6000, // sent to the model, newest first
  searchQueryChars: 300,
  refusedFrames: { limit: 20, windowMs: 60_000 }, // per socket, then it is closed
  socketsPerConversation: 10,
  eventsBeforeHistory: 100, // a socket may have this many waiting for its history; only a flood gets this far
  tenantInfo: { entries: 100, ttlMs: 10 * 60_000 },
} as const;

const KEEP_MS = 25 * HOUR;

/**
 * Fixed-window counters, one object per `ip:<hash>`, plus `shared`. Synchronous SQL with no
 * await between read and write, so concurrent calls can't interleave.
 */
export class LimitsDO extends DurableObject<Env> {
  // Created on use, not in the constructor: the alarm drops all storage, and a live instance
  // must recreate the table on its next call.
  private table() {
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS counters (bucket TEXT PRIMARY KEY, win INTEGER, n INTEGER, used INTEGER)",
    );
    return this.ctx.storage.sql;
  }

  private count(bucket: string, win: number) {
    const row = this.table()
      .exec("SELECT win, n FROM counters WHERE bucket = ?", bucket)
      .toArray()[0] as { win: number; n: number } | undefined;
    return row?.win === win ? row.n : 0;
  }

  private async put(bucket: string, win: number, n: number) {
    const now = Date.now();
    this.table().exec(
      "INSERT OR REPLACE INTO counters (bucket, win, n, used) VALUES (?, ?, ?, ?)",
      bucket,
      win,
      n,
      now,
    );
    // setting an alarm is a row write too, and the alarm re-arms itself for counters still in use
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(now + KEEP_MS);
  }

  /** `tokens`: also refuse once this object's token counter for the same window has reached it. */
  async take(bucket: string, limit: number, windowMs: number, tokens = Infinity): Promise<boolean> {
    const win = Math.floor(Date.now() / windowMs);
    const n = this.count(bucket, win);
    // A refusal writes nothing and arms nothing, so a flood of refused calls costs no rows.
    if (n >= limit || this.count("tokens", win) >= tokens) return false;
    await this.put(bucket, win, n + 1);
    return true;
  }

  async spend(tokens: number, windowMs: number) {
    const win = Math.floor(Date.now() / windowMs);
    await this.put("tokens", win, this.count("tokens", win) + tokens);
  }

  /** Drops counters idle for 25h; a counter still in use survives and re-arms the alarm. Empty means no storage left. */
  async alarm() {
    const sql = this.table();
    sql.exec("DELETE FROM counters WHERE used <= ?", Date.now() - KEEP_MS);
    const left = sql.exec("SELECT MIN(used) AS u FROM counters").one().u as number | null;
    if (left === null) await this.ctx.storage.deleteAll();
    else await this.ctx.storage.setAlarm(left + KEEP_MS);
  }
}

/** "over" = at the limit; "error" = the check itself failed (callers fail closed). Never logs the key. */
export async function take(
  env: Env,
  name: string,
  bucket: string,
  { limit, windowMs, tokens }: { limit: number; windowMs: number; tokens?: number },
): Promise<"ok" | "over" | "error"> {
  try {
    const ok = await env.LIMITS.get(env.LIMITS.idFromName(name)).take(
      bucket,
      limit,
      windowMs,
      tokens,
    );
    return ok ? "ok" : "over";
  } catch (e) {
    console.error("limits check failed", e instanceof Error ? e.message : "unknown");
    return "error";
  }
}

/**
 * Adds a finished turn's tokens to its IP's and the shared counter. Never throws: the turn is over.
 * ponytail: counted after the turn, so turns already running can overshoot a cap by what they use.
 */
export async function spend(env: Env, ip: string, tokens: number) {
  if (!tokens) return;
  try {
    await Promise.all(
      [`ip:${ip}`, "shared"].map((name) =>
        env.LIMITS.get(env.LIMITS.idFromName(name)).spend(tokens, DAY),
      ),
    );
  } catch (e) {
    console.error("token count failed", e instanceof Error ? e.message : "unknown");
  }
}
