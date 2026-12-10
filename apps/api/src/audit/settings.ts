import { desc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { SettingsHistory } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { writeAudit } from "./index.js";
import { nameOf } from "../gold/people.js";

/**
 * Configuration management (docs/behavioral-intelligence.md section 10). Every settings change is one audit row
 * settings.updated { area, before, after }, where before and after hold the changed setting by name, so the row reads on its own.
 * The target stays the stored key. Settings hold no secrets; any field whose name looks like one is dropped all the same.
 * New settings routes call recordSettingChange for each changed key, after requirePermission(ctx, req, "settings.manage").
 */

const SECRET = /(api[_-]?key|secret|token|password|passcode)/i;

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k]) => !SECRET.test(k)).map(([k, v]) => [k, scrub(v)]));
  return value;
}

/** One settings.updated row for one changed setting. area is the route's name for the group, such as "chat-timing". */
export function recordSettingChange(ctx: AppContext, change: { actor: string; area: string; key: string; storedKey?: string; before: unknown; after: unknown }): string {
  return writeAudit(ctx.db, {
    actor: change.actor,
    action: "settings.updated",
    target: change.storedKey ?? change.key,
    payload: { area: change.area, before: scrub({ [change.key]: change.before }), after: scrub({ [change.key]: change.after }) },
  });
}

/** Rows written before { area, before, after } held { from, to } and named the area only by the stored key's prefix. */
const AREA_OF_PREFIX: Array<[string, string]> = [
  ["chatTiming.", "chat-timing"],
  ["replyConsolidation.", "reply-consolidation"],
];

function legacyArea(target: string | null): { area: string; key: string } {
  const t = target ?? "";
  for (const [prefix, area] of AREA_OF_PREFIX) if (t.startsWith(prefix)) return { area, key: t.slice(prefix.length) };
  return { area: "display", key: t };
}

const HISTORY_LIMIT = 100;

/** GET /v1/settings/history: the settings changes, newest first, at most 100. */
export function settingsHistory(ctx: AppContext): SettingsHistory {
  const rows = ctx.db
    .select()
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.action, "settings.updated"))
    .orderBy(desc(schema.auditEvents.at), sql`rowid DESC`)
    .limit(HISTORY_LIMIT)
    .all();
  return SettingsHistory.parse({
    changes: rows.map((r) => {
      let p: Record<string, unknown> = {};
      try {
        p = JSON.parse(r.payload ?? "{}") as Record<string, unknown>;
      } catch {
        // an unreadable payload shows as an empty change
      }
      const legacy = legacyArea(r.target);
      const isNew = typeof p.area === "string" && "before" in p;
      return {
        id: r.id,
        at: r.at,
        actor: r.actor,
        actorName: nameOf(ctx, r.actor),
        area: isNew ? (p.area as string) : legacy.area,
        before: scrub(isNew ? p.before : { [legacy.key]: p.from }),
        after: scrub(isNew ? p.after : { [legacy.key]: p.to }),
        correlationId: r.correlationId ?? null,
      };
    }),
  });
}
