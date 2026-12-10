import { asc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { AuditTrailRow } from "@dairis/contracts";
import type { AppContext } from "../context.js";

/** The chat Audit Trail (docs/next-step-audit-trail.md section 3). It reads audit_events; it never shows a value that is not stored. */
export const TRAIL_LIMIT = 60;
/** A model-checked decision names the Message Check that ran within this long before it. */
const CHECK_WINDOW_MS = 5000;
const MODEL_CHECKED = new Set(["chat.message_sent", "chat.message_blocked", "chat.draft_checked"]);

const parse = (raw: string | null): Record<string, unknown> => {
  try {
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const FIXED_ACTORS: Record<string, string> = { airis: "Airis", simulator: "Simulator", admin: "Administrator" };

export function chatAuditTrail(ctx: AppContext, chatId: string): { chatId: string; rows: AuditTrailRow[] } {
  const { actions } = ctx.scenarios.auditTrail;
  const { rule } = ctx.scenarios.nextStep;
  const agents = new Map(ctx.db.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).all().map((a) => [a.id, a.name]));
  const actorName = (actor: string) => FIXED_ACTORS[actor] ?? (agents.has(actor) ? `${agents.get(actor)} (Agent)` : actor);

  // Oldest first, so the nearest earlier model check is the last one seen.
  const all = ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.target, chatId)).orderBy(asc(schema.auditEvents.at), sql`rowid`).all();
  let lastCheck: { at: number; label: string } | null = null;
  const rows: AuditTrailRow[] = [];
  for (const e of all) {
    const payload = parse(e.payload);
    const at = Date.parse(e.at);
    if (e.action === "ai.call" && payload.task === "message_check") {
      lastCheck = { at, label: `Message Check · ${String(payload.model)} (${String(payload.provider)})` };
      continue;
    }
    if (e.action === "ai.cache_hit" && payload.task === "message_check") {
      lastCheck = { at, label: "Message Check · Cached Result" };
      continue;
    }
    const label = actions[e.action];
    if (!label) continue;
    const variant = label.byResult?.[String(payload.result ?? payload.style ?? payload.level ?? payload.party ?? payload.action)];
    let checkedBy: string | null = null;
    // Agent Activity: a struggle change names its own rule set (agent-activity.yaml), not the Next Step rule.
    if (e.action === "airis.struggle_changed" && typeof payload.ruleVersion === "number") checkedBy = `${ctx.scenarios.agentActivity.struggle.ruleLabel} v${payload.ruleVersion}`;
    else if (typeof payload.ruleVersion === "number") checkedBy = `${rule.label} v${payload.ruleVersion}`;
    else if (MODEL_CHECKED.has(e.action) && lastCheck && at - lastCheck.at <= CHECK_WINDOW_MS) checkedBy = lastCheck.label;
    rows.push({
      id: e.id,
      at: e.at,
      actor: actorName(e.actor),
      decision: variant?.decision ?? label.decision,
      checkedBy,
      outcome: (variant?.outcome ?? label.outcome).replace("{source}", typeof payload.source === "string" ? payload.source : "the case record"),
      tone: variant?.tone ?? label.tone,
    });
  }
  return { chatId, rows: rows.reverse().slice(0, TRAIL_LIMIT) };
}
