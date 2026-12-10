import { schema } from "@dairis/db";
import { ReplyConsolidationSettings, type ReplyConsolidationSettingsUpdate } from "@dairis/contracts";
import type { z } from "zod";
import type { AppContext } from "../context.js";

/** Reply consolidation settings sit in the settings key/value table under this prefix. Arrays are stored as JSON. */
export const RC_PREFIX = "replyConsolidation.";
type Settings = z.infer<typeof ReplyConsolidationSettings>;
export type RcKey = keyof Settings;
export const RC_KEYS: RcKey[] = ["mode", "greetingMode", "holdSeconds", "waitingNoteMaxHoldSeconds", "debounceSeconds", "exceptions", "queues", "retentionDays", "devCostRm", "runningCostRmPerMonth"];

/** REPLY_CONSOLIDATION=off turns every queue off by default (the e2e stacks for specs 01 to 08 and the unit tests). */
export const consolidationDefaultOn = (env: AppContext["env"]) => String(env.REPLY_CONSOLIDATION ?? "").trim().toLowerCase() !== "off";

export function replyDefaults(ctx: Pick<AppContext, "scenarios" | "env">): Settings {
  const wa = ctx.scenarios.waCost;
  const d = wa.settingsDefaults;
  const on = consolidationDefaultOn(ctx.env);
  return {
    // docs/behavioral-intelligence.md 5.7: recommend is the default; REPLY_CONSOLIDATION_MODE=hold keeps the earlier automatic hold.
    mode: String(ctx.env.REPLY_CONSOLIDATION_MODE ?? "").trim().toLowerCase() === "hold" ? "hold" : "recommend",
    greetingMode: d.greetingMode,
    holdSeconds: d.holdSeconds,
    waitingNoteMaxHoldSeconds: d.waitingNoteMaxHoldSeconds,
    debounceSeconds: d.debounceSeconds,
    exceptions: wa.exceptions.map((e) => ({ kind: e.kind, label: e.label, enabled: e.enabled, patterns: [...e.patterns] })),
    queues: wa.businessNumbers.flatMap((n) => n.queues).map((queue) => ({ queue, enabled: on })),
    retentionDays: d.retentionDays,
    devCostRm: d.devCostRm,
    runningCostRmPerMonth: d.runningCostRmPerMonth,
  };
}

/** Stored values over the defaults. A stored value that no longer validates falls back to its default. */
export function readReplySettings(ctx: Pick<AppContext, "db" | "scenarios" | "env">): Settings {
  const out: Record<string, unknown> = { ...replyDefaults(ctx) };
  const rows = new Map(ctx.db.select().from(schema.settings).all().map((r) => [r.key, r.value]));
  for (const key of RC_KEYS) {
    const raw = rows.get(RC_PREFIX + key);
    if (raw === undefined) continue;
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ReplyConsolidationSettings.shape[key].safeParse(v).success) out[key] = v;
  }
  return ReplyConsolidationSettings.parse(out);
}

export const settingsUpdateKeys = (u: z.infer<typeof ReplyConsolidationSettingsUpdate>) => RC_KEYS.filter((k) => u[k] !== undefined);
