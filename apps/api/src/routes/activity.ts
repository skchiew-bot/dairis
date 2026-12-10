import type { FastifyInstance, FastifyRequest } from "fastify";
import { schema } from "@dairis/db";
import { ActivitySettings, ActivitySettingsUpdate, PostActivitySignals, PostActivitySignalsResponse } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { writeAudit } from "../audit/index.js";
import { signedIn } from "../gold/people.js";
import { sessionWorld } from "../live/world.js";
import { tokenOf } from "../auth/sessions.js";
import { recordSignals } from "../activity/service.js";
import { ACTIVITY_KEYS, ACTIVITY_PREFIX, readActivitySettings } from "../activity/settings.js";

/** navigator.sendBeacon may post the batch as text/plain: the JSON is read from the string then. */
const bodyOf = (req: FastifyRequest) => {
  if (typeof req.body !== "string") return req.body;
  try {
    return JSON.parse(req.body) as unknown;
  } catch {
    return undefined;
  }
};

export async function activityRoutes(app: FastifyInstance, ctx: AppContext) {
  /**
   * Focus signals from the Workbench and Agent Monitoring (docs/agent-activity.md section 3). 401 without a session. Only the fact that
   * input happened is stored, never what was typed. Audited activity.signals_recorded once per batch, with counts.
   */
  app.post("/v1/activity/signals", async (req) => {
    const person = signedIn(ctx, req);
    const body = parseInput(PostActivitySignals, bodyOf(req));
    return PostActivitySignalsResponse.parse(await recordSignals(ctx, person.id, sessionWorld(ctx, req), body));
  });

  /** Tracking and agent nudges (administrator). Same access as the other settings routes; each changed key is audited settings.updated. */
  app.get("/v1/settings/activity", async () => ActivitySettings.parse(readActivitySettings(ctx)));

  app.put("/v1/settings/activity", async (req) => {
    const next = parseInput(ActivitySettingsUpdate, req.body);
    const before = readActivitySettings(ctx);
    const actor = ctx.sessions.get(tokenOf(req))?.agentId ?? "admin";
    for (const key of ACTIVITY_KEYS) {
      const to = next[key];
      if (to === undefined) continue;
      const stored = ACTIVITY_PREFIX + key;
      ctx.db.insert(schema.settings).values({ key: stored, value: String(to) }).onConflictDoUpdate({ target: schema.settings.key, set: { value: String(to) } }).run();
      if (to !== before[key]) writeAudit(ctx.db, { actor, action: "settings.updated", target: stored, payload: { from: before[key], to } });
    }
    return ActivitySettings.parse(readActivitySettings(ctx));
  });
}
