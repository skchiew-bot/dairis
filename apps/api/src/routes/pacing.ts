import type { FastifyInstance } from "fastify";
import { PacingSettings, PacingSettingsUpdate } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { recordSettingChange } from "../audit/settings.js";
import { requirePermission } from "../auth/permissions.js";
import { readPacingSettings, writePacingSettings } from "../chats/pacingSettings.js";

/** GET and PUT /v1/settings/pacing (docs/behavioral-intelligence.md 5.3 to 5.5). PUT needs settings.manage; every changed key writes audit settings.updated { area: "pacing", before, after }. */
export async function pacingRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/settings/pacing", async () => PacingSettings.parse(readPacingSettings(ctx)));

  app.put("/v1/settings/pacing", async (req) => {
    const actor = requirePermission(ctx, req, "settings.manage").id;
    const next = parseInput(PacingSettingsUpdate, req.body);
    for (const c of writePacingSettings(ctx, next)) recordSettingChange(ctx, { actor, area: "pacing", key: c.key, storedKey: `pacing.${c.key}`, before: c.from, after: c.to });
    return PacingSettings.parse(readPacingSettings(ctx));
  });
}
