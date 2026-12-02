import { DurableObject } from "cloudflare:workers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Every public-demo limit, in one place. */
export const LIMIT = {
  conversationsPerIp: { limit: 10, windowMs: HOUR },
  turnsPerIp: { limit: 6, windowMs: 60_000 },
  turnsPerIpDay: { limit: 20, windowMs: DAY }, // one visitor can't drain the tenant's budget
  turnsPerTenant: { limit: 80, windowMs: DAY }, // resets 00:00 UTC
  keyedTurnsPerIpDay: { limit: 200, windowMs: DAY }, // on the visitor's own key, instead of the two daily limits above
  waitingTurns: 2, // besides the one running
  toolCallsPerTurn: 8,
} as const;

const KEEP_MS = 25 * HOUR;

/**
 * Fixed-window counters, one object per `ip:<hash>` or `tenant:<id>`. Synchronous SQL with no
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

  async take(bucket: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const win = Math.floor(now / windowMs);
    const sql = this.table();
    const row = sql.exec("SELECT win, n FROM counters WHERE bucket = ?", bucket).toArray()[0] as
      | { win: number; n: number }
      | undefined;
    const n = row?.win === win ? row.n : 0;
    // A refusal writes nothing and arms nothing, so a flood of refused calls costs no rows.
    if (n >= limit) return false;
    sql.exec(
      "INSERT OR REPLACE INTO counters (bucket, win, n, used) VALUES (?, ?, ?, ?)",
      bucket,
      win,
      n + 1,
      now,
    );
    await this.ctx.storage.setAlarm(now + KEEP_MS);
    return true;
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
  { limit, windowMs }: { limit: number; windowMs: number },
): Promise<"ok" | "over" | "error"> {
  try {
    const ok = await env.LIMITS.get(env.LIMITS.idFromName(name)).take(bucket, limit, windowMs);
    return ok ? "ok" : "over";
  } catch (e) {
    console.error("limits check failed", e instanceof Error ? e.message : "unknown");
    return "error";
  }
}
