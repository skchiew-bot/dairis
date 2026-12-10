import type { FastifyInstance, FastifyRequest } from "fastify";
import { ValidationGovernance, WhatsAppRateSettings } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { signedIn } from "../gold/people.js";
import { readValidationGovernance, writeValidationGovernance, VALIDATION_SETTING } from "../airis/validation.js";
import { RATES_PREFIX, readWhatsAppRates, writeWhatsAppRates } from "../replies/rates.js";

/** The signed-in person who may change settings: 401 without a session, 403 without settings.manage (docs/behavioral-intelligence.md section 10). */
function settingsManager(ctx: AppContext, req: FastifyRequest) {
  const person = signedIn(ctx, req);
  // RBAC: use requirePermission after merge
  if (!person.permissions.includes("settings.manage")) throw new HttpError(403, "You do not have permission to change settings");
  return person;
}

/**
 * Response validation governance (5.6) and the WhatsApp rates that price message optimization savings (5.7).
 * GET is open like the other settings; PUT needs settings.manage and writes audit settings.updated { area, before, after } when anything changes.
 */
export async function validationSettingsRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/settings/validation", async () => ValidationGovernance.parse(readValidationGovernance(ctx)));

  app.put("/v1/settings/validation", async (req) => {
    const person = settingsManager(ctx, req);
    const next = parseInput(ValidationGovernance, req.body);
    const { before, after, changed } = writeValidationGovernance(ctx, next.actions);
    if (changed.length) writeAudit(ctx.db, { actor: person.id, action: "settings.updated", target: VALIDATION_SETTING, payload: { area: "validation", changed, before, after } });
    return ValidationGovernance.parse(readValidationGovernance(ctx));
  });

  app.get("/v1/settings/whatsapp-rates", async () => WhatsAppRateSettings.parse(readWhatsAppRates(ctx)));

  app.put("/v1/settings/whatsapp-rates", async (req) => {
    const person = settingsManager(ctx, req);
    const next = parseInput(WhatsAppRateSettings.partial(), req.body);
    const { before, after, changed } = writeWhatsAppRates(ctx, next);
    if (changed.length) writeAudit(ctx.db, { actor: person.id, action: "settings.updated", target: RATES_PREFIX.slice(0, -1), payload: { area: "whatsapp_rates", changed, before, after } });
    return WhatsAppRateSettings.parse(readWhatsAppRates(ctx));
  });
}
