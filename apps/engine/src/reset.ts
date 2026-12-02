import { scoped } from "@mujeeb/db";
import type { Deps } from "./deps.ts";

// Keep in step with "triggers.crons" in wrangler.jsonc.
export const CRON_INDEX = "*/5 * * * *";
export const CRON_RESET = "0 22 * * *"; // 02:00 in Dubai

const DAY_MS = 24 * 3600_000;

/**
 * Nightly: delete demo conversations older than 24 h (messages, audit rows, approvals and spans
 * cascade), then reset the mock telco once. Only tenants with a demo customer are touched.
 * Pass `tenantIds` to limit it (tests do); without it every demo tenant is reset.
 */
export async function resetDemo(deps: Deps, tenantIds?: string[]) {
  const rows = await deps.db.customer.findMany({
    where: { demo: true, ...(tenantIds && { tenantId: { in: tenantIds } }) },
    select: { tenantId: true },
    distinct: ["tenantId"],
  });
  const cutoff = new Date(Date.now() - DAY_MS);
  for (const { tenantId } of rows) {
    try {
      await scoped(deps.db, tenantId).deleteConversationsBefore(cutoff);
    } catch (err) {
      console.error(`demo reset failed for tenant ${tenantId}`, err);
    }
  }
  if (!rows.length) return;
  try {
    const res = await deps.fetch(`${deps.env.TELCO_API_URL}/reset`, {
      method: "POST",
      headers: { "x-api-key": deps.env.TELCO_API_KEY ?? "" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`telco reset failed: ${res.status}`);
  } catch (err) {
    console.error("telco reset failed", err instanceof Error ? err.name : "error");
  }
}
