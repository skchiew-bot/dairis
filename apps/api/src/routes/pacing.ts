import type { FastifyInstance } from "fastify";
import { PacingSettings, PacingSettingsUpdate } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { writeAudit } from "../audit/index.js";
import { tokenOf } from "../auth/sessions.js";
import { readPacingSettings, writePacingSettings } from "../chats/pacingSettings.js";

/** GET and PUT /v1/settings/pacing (docs/behavioral-intelligence.md 5.3 to 5.5). Every changed key writes audit settings.updated. */
export async function pacingRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/settings/pacing", async () => PacingSettings.parse(readPacingSettings(ctx)));

  app.put("/v1/settings/pacing", async (req) => {
    const next = parseInput(PacingSettingsUpdate, req.body);
    const actor = ctx.sessions.get(tokenOf(req))?.agentId ?? "admin";
    for (const c of writePacingSettings(ctx, next)) writeAudit(ctx.db, { actor, action: "settings.updated", target: `pacing.${c.key}`, payload: { area: "pacing", key: c.key, from: c.from, to: c.to } });
    return PacingSettings.parse(readPacingSettings(ctx));
  });
}
