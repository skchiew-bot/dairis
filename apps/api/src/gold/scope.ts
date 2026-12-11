import type { GoldWorldInfo, KnowledgeArticleRef, World } from "@dairis/contracts";
import type { AppContext } from "../context.js";

/**
 * Gold Cases serve one world (docs/live-ewallet.md, section Gold Cases). telco is the Simulator's Kirana Mobile data (gold-cases.yaml);
 * ewallet is Sutera Pay's Live data (gold-cases-sutera-pay.yaml) with the Sutera Pay knowledge base. Everything world-specific is read here.
 */

export interface GoldScenario {
  id: string;
  label: string;
  classification: string;
  articleId: string | null;
  intents: string[];
  cues: string[];
  ticketCategories: string[];
  /** Live only: the personas a Live chat is classified by. */
  personas: string[];
}
export interface GoldCategory {
  id: string;
  label: string;
  scenarios: GoldScenario[];
}

export function taxonomyOf(ctx: AppContext, world: World): GoldCategory[] {
  if (world === "ewallet") return ctx.scenarios.liveGold.taxonomy.map((c) => ({ id: c.id, label: c.label, scenarios: c.scenarios.map((s) => ({ ...s, intents: [], cues: [], ticketCategories: [] })) }));
  return ctx.scenarios.gold.taxonomy.map((c) => ({ id: c.id, label: c.label, scenarios: c.scenarios.map((s) => ({ ...s, personas: [] })) }));
}

export const teamsOf = (ctx: AppContext, world: World): string[] => (world === "ewallet" ? ctx.scenarios.liveGold.teams : ctx.scenarios.gold.teams);

/** The team a person works in, in this world. In Live every demo person serves the Live team (Sutera Pay Care). */
export const teamIn = (ctx: AppContext, world: World, team: string): string => (world === "ewallet" ? ctx.scenarios.live.brand.team : team);

export const draftDefaultsOf = (ctx: AppContext, world: World) => (world === "ewallet" ? ctx.scenarios.liveGold.playbookDraftDefaults : ctx.scenarios.gold.playbookDraftDefaults);

/** Id prefixes: the Simulator keeps GC- and PB- plus three digits; Live uses its own prefixes, so the two never meet. */
export const prefixOf = (ctx: AppContext, world: World, kind: "gold_case" | "playbook"): string => {
  if (world === "ewallet") return kind === "gold_case" ? ctx.scenarios.liveGold.idPrefixes.goldCase : ctx.scenarios.liveGold.idPrefixes.playbook;
  return kind === "gold_case" ? "GC-" : "PB-";
};

/** A knowledge article of this world as a reference, or null. Live articles are Sutera Pay's (version 1, the KB's approval date). */
export function articleRefIn(ctx: AppContext, world: World, id: string | null | undefined): KnowledgeArticleRef | null {
  if (!id) return null;
  if (world === "ewallet") {
    const k = ctx.scenarios.kb.articles.find((a) => a.id === id);
    return k ? { id: k.id, title: k.title, version: 1, approvedAt: ctx.scenarios.kb.approvedAt } : null;
  }
  const a = ctx.scenarios.gold.knowledgeArticles.find((k) => k.id === id);
  return a ? { id: a.id, title: a.title, version: a.version, approvedAt: a.approvedAt } : null;
}

/** GET /v1/gold-cases/world. The Simulator returns nulls, so its screen keeps its own words exactly. */
export function worldInfo(ctx: AppContext, world: World): GoldWorldInfo {
  if (world !== "ewallet") return { world, brand: null, caption: null, policyCaption: null };
  const lg = ctx.scenarios.liveGold;
  return { world, brand: lg.brand, caption: lg.caption, policyCaption: lg.policyCaption };
}

/** Extra audit payload for a Live item: { world: "ewallet" }. The Simulator's audit payloads stay exactly as they were. */
export const worldTag = (world: World): { world?: "ewallet" } => (world === "ewallet" ? { world } : {});
