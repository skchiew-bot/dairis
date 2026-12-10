import type { ChatScenario } from "@dairis/scenarios";
import type { AppContext } from "../context.js";
import { livePersonaOf } from "../live/world.js";
import { scenarioOf } from "./panel.js";

/**
 * The verified facts of a chat's case (docs/behavioral-intelligence.md 5.6, accuracy): the scenario's own `facts:` and the knowledge
 * articles that apply to it. Simulator chats: the Gold Case knowledge articles for the scenario's brief topics. Live chats: the persona's
 * facts and its Sutera Pay articles. Nothing here is invented: every line is already in the scenario data.
 */
export function caseFacts(ctx: AppContext, chat: { id?: string; customerId?: string; scenarioId: string }): string[] {
  const sc = scenarioOf(ctx, chat);
  return sc ? factsOfScenario(ctx, sc) : [];
}

export function factsOfScenario(ctx: Pick<AppContext, "scenarios">, sc: ChatScenario): string[] {
  const persona = livePersonaOf(ctx, sc.id);
  if (persona) {
    const articles = ctx.scenarios.kb.articles.filter((a) => persona.kbArticles.includes(a.id));
    return [...persona.facts, ...articles.flatMap((a) => a.body)];
  }
  const topics = new Set(Object.keys(sc.briefTopics ?? {}));
  const articles = ctx.scenarios.gold.knowledgeArticles.filter((a) => a.scenarioIds.some((id) => topics.has(id)));
  return [...sc.facts, ...articles.flatMap((a) => a.points)];
}

/** The words that say what a case is about: the topic, the handover, the journey, the case check and the facts. Relevance reads them. */
export function caseTopicText(ctx: Pick<AppContext, "scenarios">, sc: ChatScenario): string[] {
  const persona = livePersonaOf(ctx, sc.id);
  const articles = persona
    ? ctx.scenarios.kb.articles.filter((a) => persona.kbArticles.includes(a.id)).flatMap((a) => [a.title, a.summary, ...a.keywords])
    : ctx.scenarios.gold.knowledgeArticles.filter((a) => a.scenarioIds.some((id) => Object.keys(sc.briefTopics ?? {}).includes(id))).flatMap((a) => [a.title, a.summary]);
  return [
    sc.inquiryTopic,
    sc.handoverSummary,
    sc.handoverContext.lastConversation,
    ...sc.handoverContext.openTickets.map((t) => t.title),
    ...Object.values(sc.briefTopics ?? {}),
    ...sc.journey.contacts.flatMap((c) => [c.channel, c.summary]),
    sc.caseCheck.explanation,
    ...(persona ? [persona.label, persona.goal] : []),
    ...factsOfScenario(ctx, sc),
    ...articles,
  ];
}
