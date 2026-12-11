import { like } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ArticulatorQuality, type World } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { worldOfChatId } from "../live/world.js";

const MYT_OFFSET_MS = 8 * 3600_000;

/** GET /v1/quality/articulator: today's counts (Malaysia time) from audit_events of the world's chats. A pure read. */
export function articulatorQuality(ctx: AppContext, now: Date = new Date(), world: World = "telco"): ArticulatorQuality {
  const date = new Date(now.getTime() + MYT_OFFSET_MS).toISOString().slice(0, 10);
  const from = new Date(`${date}T00:00:00+08:00`).toISOString();
  const rows = ctx.db.select({ action: schema.auditEvents.action, payload: schema.auditEvents.payload, at: schema.auditEvents.at, target: schema.auditEvents.target }).from(schema.auditEvents).where(like(schema.auditEvents.action, "articulator.%")).all().filter((r) => r.at >= from && worldOfChatId(ctx.db, r.target) === world);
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
