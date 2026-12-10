import { schema } from "@dairis/db";
import { PACING_DEFAULTS, PacingSettings } from "@dairis/contracts";
import type { AppContext } from "../context.js";

/**
 * Pacing settings (docs/behavioral-intelligence.md 5.3 to 5.5): the Live Chat cooldown, controlled exceptions, the burst guard and
 * the dependency alert. Stored in the settings key/value table as JSON under "pacing.<key>". A stored value that fails the
 * contract reads as its default.
 */
export const PACING_PREFIX = "pacing.";
export const PACING_KEYS = Object.keys(PACING_DEFAULTS) as Array<keyof PacingSettings>;

export function readPacingSettings(ctx: Pick<AppContext, "db">): PacingSettings {
  const rows = new Map(ctx.db.select().from(schema.settings).all().map((r) => [r.key, r.value]));
  const out: Record<string, unknown> = { ...PACING_DEFAULTS };
  for (const key of PACING_KEYS) {
    const raw = rows.get(PACING_PREFIX + key);
    if (raw === undefined) continue;
    try {
      const value = JSON.parse(raw) as unknown;
      const one = PacingSettings.shape[key].safeParse(value);
      if (one.success) out[key] = one.data;
    } catch {
      // unreadable: keep the default
    }
  }
  return PacingSettings.parse(out);
}

/** Writes the changed keys and returns them as { key, from, to } for the audit row. */
export function writePacingSettings(ctx: Pick<AppContext, "db">, next: Partial<PacingSettings>): Array<{ key: keyof PacingSettings; from: unknown; to: unknown }> {
  const before = readPacingSettings(ctx);
  const changed: Array<{ key: keyof PacingSettings; from: unknown; to: unknown }> = [];
  for (const key of PACING_KEYS) {
    const to = next[key];
    if (to === undefined || JSON.stringify(to) === JSON.stringify(before[key])) continue;
    const value = JSON.stringify(to);
    ctx.db.insert(schema.settings).values({ key: PACING_PREFIX + key, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
    changed.push({ key, from: before[key], to });
  }
  return changed;
}
