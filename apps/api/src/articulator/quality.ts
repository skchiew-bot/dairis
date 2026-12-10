import { like } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ArticulatorQuality } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { readDemoRun } from "../demo/run.js";

const MYT_OFFSET_MS = 8 * 3600_000;

/**
 * GET /v1/quality/articulator: today's counts (Malaysia time) from audit_events. A pure read. After a Demo Control Center reset today,
 * the counts start at the reset, so an earlier run's checks are not shown as this run's.
 */
export function articulatorQuality(ctx: AppContext, now: Date = new Date()): ArticulatorQuality {
  const date = new Date(now.getTime() + MYT_OFFSET_MS).toISOString().slice(0, 10);
  const midnight = new Date(`${date}T00:00:00+08:00`).toISOString();
  const runStart = readDemoRun(ctx.db)?.startedAt;
  const from = runStart && runStart > midnight ? runStart : midnight;
  const rows = ctx.db.select({ action: schema.auditEvents.action, payload: schema.auditEvents.payload, at: schema.auditEvents.at }).from(schema.auditEvents).where(like(schema.auditEvents.action, "articulator.%")).all().filter((r) => r.at >= from);
  const count = (action: string) => rows.filter((r) => r.action === action).length;
  const explained = rows.filter((r) => r.action === "articulator.version_used" && (JSON.parse(r.payload ?? "{}") as { style?: string }).style === "explain").length;
  return ArticulatorQuality.parse({
    date,
    flagged: count("articulator.draft_flagged"),
    used: count("articulator.version_used"),
    kept: count("articulator.version_kept"),
    understood: count("articulator.reply_understood"),
    notUnderstood: count("articulator.reply_not_understood"),
    explained,
    articulated: count("articulator.articulated"),
  });
}
