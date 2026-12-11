import type { FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { liveScenario, type ChatScenario, type LiveIdentity, type LivePersona } from "@dairis/scenarios";
import type { World } from "@dairis/contracts";
import type { AppContext, Db } from "../context.js";
import { tokenOf } from "../auth/sessions.js";
import { liveTicketIds } from "./history.js";

/** Live mode (docs/live-ewallet.md section 2). A session serves one world; a chat belongs to one world; a chat of the other world is 404. */

export const livePersonaOf = (ctx: Pick<AppContext, "scenarios">, scenarioId: string): LivePersona | undefined => ctx.scenarios.live.personas.find((p) => p.id === scenarioId);
/** True when the scenario id is one of the Sutera Pay personas, so the chat is an e-wallet chat whatever else is known about it. */
export const isLiveScenarioId = (ctx: Pick<AppContext, "scenarios">, scenarioId: string) => !!livePersonaOf(ctx, scenarioId);

/** The world of the signed-in session. No session (the simulator process, tests that never sign in) serves the telco world, exactly as before. */
export function sessionWorld(ctx: AppContext, req: FastifyRequest): World {
  return ctx.sessions.get(tokenOf(req))?.world ?? "telco";
}

export const worldOfChatId = (db: Db, chatId: string | null | undefined): World => (chatId ? (db.select({ w: schema.chats.world }).from(schema.chats).where(eq(schema.chats.id, chatId)).get()?.w ?? "telco") : "telco");

/** Live customers have ids starting cus-live-. Find an Account and the journey use it to stay inside one world. */
export const LIVE_CUSTOMER_PREFIX = "cus-live-";
export const worldOfCustomerId = (customerId: string): World => (customerId.startsWith(LIVE_CUSTOMER_PREFIX) ? "ewallet" : "telco");

/** The world a survey belongs to: its customer's. Live customers have ids starting cus-live-. */
export const worldOfSurvey = (survey: { customerId: string }): World => worldOfCustomerId(survey.customerId);

const cache = new WeakMap<AppContext["scenarios"], Map<string, ChatScenario>>();

const identityOf = (row: typeof schema.customers.$inferSelect): LiveIdentity => ({
  fullName: row.nameFull,
  maskedName: row.nameMasked,
  initials: row.nameFull.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase(),
  nricFull: row.nricFull,
  nricMasked: row.nricMasked,
  phoneFull: row.phoneFull,
  phoneMasked: row.phoneMasked,
  email: row.email ?? "",
  replyPace: "normal",
});

/** The step-engine scenario of one Live customer: the persona's script shape with that customer's generated identity. Rebuilt from the database, so it survives a restart. */
export function liveScenarioOf(ctx: AppContext, chat: { id?: string; customerId?: string; scenarioId: string }): ChatScenario | undefined {
  const persona = livePersonaOf(ctx, chat.scenarioId);
  if (!persona) return undefined;
  const customerId = chat.customerId ?? (chat.id ? ctx.db.select({ c: schema.chats.customerId }).from(schema.chats).where(eq(schema.chats.id, chat.id)).get()?.c : undefined);
  const key = `${persona.id}|${customerId ?? ""}`;
  let byKey = cache.get(ctx.scenarios);
  if (!byKey) cache.set(ctx.scenarios, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;
  const row = customerId ? ctx.db.select().from(schema.customers).where(eq(schema.customers.id, customerId)).get() : undefined;
  const identity: LiveIdentity = row ? identityOf(row) : { fullName: "Customer C.", maskedName: "C•••••• C.", initials: "CC", nricFull: "900101-18-0000", nricMasked: "900101-18-••••", phoneFull: "+60 12-000 0000", phoneMasked: "+60 12-••• 0000", email: "customer@example.com", replyPace: "normal" };
  // The customer's history tickets (docs/live-ewallet.md, Customer History) can carry other ids than the YAML: the Case Check names the customer's own.
  const sc = liveScenario(ctx.scenarios.live, persona, identity, customerId ? liveTicketIds(ctx, customerId, persona) : {});
  byKey.set(key, sc);
  return sc;
}

/** The chat's scenario in either world: a Simulator scenario by id, or a Live customer's. */
export const findScenario = (ctx: AppContext, chat: { id?: string; customerId?: string; scenarioId: string }): ChatScenario | undefined => ctx.scenarios.chats.find((s) => s.id === chat.scenarioId) ?? liveScenarioOf(ctx, chat);

/** Persona-level scenarios (one per persona, a placeholder identity): what the Mock provider reads for e-wallet chats. */
export const livePersonaScenarios = (scenarios: AppContext["scenarios"]): ChatScenario[] =>
  scenarios.live.personas.map((p) => liveScenario(scenarios.live, p, { fullName: "Customer C.", maskedName: "C•••••• C.", initials: "CC", nricFull: "900101-18-0000", nricMasked: "900101-18-••••", phoneFull: "+60 12-000 0000", phoneMasked: "+60 12-••• 0000", email: "customer@example.com", replyPace: "normal" }));
