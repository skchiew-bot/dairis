import type { FastifyInstance } from "fastify";
import { schema } from "@dairis/db";
import { ReplyConsolidationSettings, ReplyConsolidationSettingsUpdate, ChatTimingSettings, ChatTimingSettingsUpdate, DisplaySettings, DisplaySettingsUpdate } from "@dairis/contracts";
import { recordSettingChange, settingsHistory } from "../audit/settings.js";
import { requirePermission } from "../auth/permissions.js";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { readChatTiming, TIMING_KEYS, TIMING_PREFIX } from "../chats/timing.js";
import { RC_PREFIX, readReplySettings, settingsUpdateKeys } from "../replies/settings.js";
import { HttpError } from "../context.js";
import { nextStepDefault } from "../airis/nextStep.js";
import { signedIn } from "../gold/people.js";

const KEYS = ["blinkEnabled", "apiActivityVisible", "turnArrowsAnimated", "nextStepCheck"] as const;

/** nextStepCheck defaults to true, or false when NEXT_STEP_CHECK=off. */
function defaultsOf(ctx: AppContext): Record<(typeof KEYS)[number], boolean> {
  return { blinkEnabled: true, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: nextStepDefault(ctx.env) };
}

function readSettings(ctx: AppContext) {
  const rows = new Map(ctx.db.select().from(schema.settings).all().map((r) => [r.key, r.value]));
  const defaults = defaultsOf(ctx);
  const read = (k: (typeof KEYS)[number]) => (rows.has(k) ? rows.get(k) === "true" : defaults[k]);
  return DisplaySettings.parse({ blinkEnabled: read("blinkEnabled"), apiActivityVisible: read("apiActivityVisible"), turnArrowsAnimated: read("turnArrowsAnimated"), nextStepCheck: read("nextStepCheck") });
}

/**
 * Settings. Anyone may read them. Every change needs settings.manage (the Team Lead): requirePermission answers 401 without a session
 * and 403 without the permission, before the body is read. Each changed key writes one settings.updated { area, before, after } row.
 * A new settings route that changes a value must call requirePermission(ctx, req, "settings.manage") and recordSettingChange too.
 */
export async function settingsRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/settings", async () => readSettings(ctx));

  app.put("/v1/settings", async (req) => {
    const actor = requirePermission(ctx, req, "settings.manage").id;
    const next = parseInput(DisplaySettingsUpdate, req.body);
    const before = readSettings(ctx);
    for (const key of KEYS) {
      const to = next[key];
      if (to === undefined) continue;
      ctx.db.insert(schema.settings).values({ key, value: String(to) }).onConflictDoUpdate({ target: schema.settings.key, set: { value: String(to) } }).run();
      if (to !== before[key]) recordSettingChange(ctx, { actor, area: "display", key, before: before[key], after: to });
    }
    return readSettings(ctx);
  });

  /** Chat timing (reminders, auto-close, the agent wait alert). Values sit in the settings table under "chatTiming.". */
  app.get("/v1/settings/chat-timing", async () => ChatTimingSettings.parse(readChatTiming(ctx)));

  app.put("/v1/settings/chat-timing", async (req) => {
    const actor = requirePermission(ctx, req, "settings.manage").id;
    const next = parseInput(ChatTimingSettingsUpdate, req.body);
    const before = readChatTiming(ctx);
    for (const key of TIMING_KEYS) {
      const to = next[key];
      if (to === undefined) continue;
      const stored = TIMING_PREFIX + key;
      ctx.db.insert(schema.settings).values({ key: stored, value: String(to) }).onConflictDoUpdate({ target: schema.settings.key, set: { value: String(to) } }).run();
      if (to !== before[key]) recordSettingChange(ctx, { actor, area: "chat-timing", key, storedKey: stored, before: before[key], after: to });
    }
    return ChatTimingSettings.parse(readChatTiming(ctx));
  });

  /** Reply consolidation (docs/reply-consolidation.md section 8). Each changed key is audited settings.updated. */
  app.get("/v1/settings/reply-consolidation", async () => ReplyConsolidationSettings.parse(readReplySettings(ctx)));

  app.put("/v1/settings/reply-consolidation", async (req) => {
    const actor = requirePermission(ctx, req, "settings.manage").id;
    const next = parseInput(ReplyConsolidationSettingsUpdate, req.body);
    const before = readReplySettings(ctx);
    const merged = { ...before, ...next };
    // Exceptions and queues are merged by kind and queue name, so a request can change one of them.
    if (next.exceptions) {
      const kinds = new Set(next.exceptions.map((e) => e.kind));
      if (kinds.size !== next.exceptions.length) throw new HttpError(400, "Invalid request. body.exceptions: each exception kind may appear once");
      merged.exceptions = before.exceptions.map((e) => next.exceptions!.find((n) => n.kind === e.kind) ?? e);
    }
    if (next.queues) {
      const known = new Set(before.queues.map((q) => q.queue));
      const unknown = next.queues.find((q) => !known.has(q.queue));
      if (unknown) throw new HttpError(400, `Invalid request. body.queues: unknown queue "${unknown.queue}"`);
      merged.queues = before.queues.map((q) => next.queues!.find((n) => n.queue === q.queue) ?? q);
    }
    if (merged.waitingNoteMaxHoldSeconds < merged.holdSeconds) throw new HttpError(400, "Invalid request. body.waitingNoteMaxHoldSeconds: must be at least the hold timer");
    for (const key of settingsUpdateKeys(next)) {
      const to = merged[key];
      if (JSON.stringify(to) === JSON.stringify(before[key])) continue;
      ctx.db.insert(schema.settings).values({ key: RC_PREFIX + key, value: JSON.stringify(to) }).onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify(to) } }).run();
      recordSettingChange(ctx, { actor, area: "reply-consolidation", key, storedKey: RC_PREFIX + key, before: before[key], after: to });
    }
    return ReplyConsolidationSettings.parse(readReplySettings(ctx));
  });

  /** Configuration history: every settings.updated row, newest first, at most 100. Needs a signed-in session. */
  app.get("/v1/settings/history", async (req) => {
    signedIn(ctx, req);
    return settingsHistory(ctx);
  });
}
