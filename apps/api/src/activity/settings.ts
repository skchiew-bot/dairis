import { schema } from "@dairis/db";
import { ACTIVITY_DEFAULTS, ActivitySettings } from "@dairis/contracts";
import type { AppContext } from "../context.js";

/** Agent Activity settings live in the settings key/value table under this prefix ("activity.trackingEnabled"). */
export const ACTIVITY_PREFIX = "activity.";
export const ACTIVITY_KEYS = Object.keys(ACTIVITY_DEFAULTS) as Array<keyof ActivitySettings>;

/** Stored values over the defaults (tracking and agent nudges on). A stored value that is not "true" or "false" reads as its default. */
export function readActivitySettings(ctx: Pick<AppContext, "db">): ActivitySettings {
  const rows = new Map(ctx.db.select().from(schema.settings).all().map((r) => [r.key, r.value]));
  const out: ActivitySettings = { ...ACTIVITY_DEFAULTS };
  for (const key of ACTIVITY_KEYS) {
    const raw = rows.get(ACTIVITY_PREFIX + key);
    if (raw === "true" || raw === "false") out[key] = raw === "true";
  }
  return ActivitySettings.parse(out);
}
