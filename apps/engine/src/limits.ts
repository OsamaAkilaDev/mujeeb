import { DurableObject } from "cloudflare:workers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Every public-demo limit, in one place. */
export const LIMIT = {
  conversationsPerIp: { limit: 10, windowMs: HOUR },
  turnsPerIp: { limit: 6, windowMs: 60_000 },
  turnsPerTenant: { limit: 80, windowMs: DAY }, // resets 00:00 UTC
  waitingTurns: 2, // besides the one running
} as const;

const KEEP_MS = 25 * HOUR;

/**
 * Fixed-window counters, one object per `ip:<hash>` or `tenant:<id>`. Synchronous SQL with no
 * await between read and write, so concurrent calls can't interleave.
 */
export class LimitsDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS counters (bucket TEXT PRIMARY KEY, win INTEGER, n INTEGER, used INTEGER)",
    );
  }

  async take(bucket: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const win = Math.floor(now / windowMs);
    const sql = this.ctx.storage.sql;
    const row = sql.exec("SELECT win, n FROM counters WHERE bucket = ?", bucket).toArray()[0] as
      | { win: number; n: number }
      | undefined;
    const n = row?.win === win ? row.n : 0;
    const ok = n < limit;
    sql.exec(
      "INSERT OR REPLACE INTO counters (bucket, win, n, used) VALUES (?, ?, ?, ?)",
      bucket,
      win,
      ok ? n + 1 : n,
      now,
    );
    await this.ctx.storage.setAlarm(now + KEEP_MS);
    return ok;
  }

  /** Drops only counters idle for 25h; a counter still in use survives and re-arms the alarm. */
  async alarm() {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM counters WHERE used <= ?", Date.now() - KEEP_MS);
    const left = sql.exec("SELECT MIN(used) AS u FROM counters").one().u as number | null;
    if (left !== null) await this.ctx.storage.setAlarm(left + KEEP_MS);
  }
}

/** One limits check. Fails closed: a limits error counts as "refused". Never logs the key. */
export async function take(
  env: Env,
  name: string,
  bucket: string,
  { limit, windowMs }: { limit: number; windowMs: number },
) {
  try {
    return await env.LIMITS.get(env.LIMITS.idFromName(name)).take(bucket, limit, windowMs);
  } catch (e) {
    console.error("limits check failed", e instanceof Error ? e.message : "unknown");
    return false;
  }
}
