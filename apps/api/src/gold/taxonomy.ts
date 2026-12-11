import type { World } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { taxonomyOf, teamsOf } from "./scope.js";

export const categories = (ctx: AppContext, world: World = "telco") => taxonomyOf(ctx, world);

export function labels(ctx: AppContext, categoryId: string, scenarioId: string, world: World = "telco") {
  const cat = categories(ctx, world).find((c) => c.id === categoryId);
  const sc = cat?.scenarios.find((s) => s.id === scenarioId);
  return { categoryLabel: cat?.label ?? categoryId, scenarioLabel: sc?.label ?? scenarioId };
}

/** 400 unless the scenario belongs to the category and every team is a known team, in this world. */
export function validateScope(ctx: AppContext, categoryId: string, scenarioId: string, teamScope: string[], world: World = "telco") {
  const cat = categories(ctx, world).find((c) => c.id === categoryId);
  if (!cat) throw new HttpError(400, `Unknown category ${categoryId}`);
  if (!cat.scenarios.some((s) => s.id === scenarioId)) throw new HttpError(400, `Unknown scenario ${scenarioId} in ${cat.label}`);
  const teams = teamsOf(ctx, world);
  for (const t of teamScope) if (!teams.includes(t)) throw new HttpError(400, `Unknown team ${t}`);
}

export function scenarioByIntent(ctx: AppContext, intent: string) {
  for (const c of categories(ctx)) for (const s of c.scenarios) if (s.intents.includes(intent)) return { category: c, scenario: s };
  return null;
}

export function scenarioByTicketCategory(ctx: AppContext, ticketCategory: string) {
  for (const c of categories(ctx)) for (const s of c.scenarios) if (s.ticketCategories.includes(ticketCategory)) return { category: c, scenario: s };
  return null;
}

/** Live: the Sutera Pay scenario a persona (live-ewallet.yaml) sits in. */
export function scenarioByPersona(ctx: AppContext, personaId: string) {
  for (const c of categories(ctx, "ewallet")) for (const s of c.scenarios) if (s.personas.includes(personaId)) return { category: c, scenario: s };
  return null;
}
