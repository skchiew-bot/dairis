import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { Event } from "@dairis/contracts";
import type { Db } from "../context.js";
import { channelRules, SLOT_CHANNELS } from "./channels.js";

type World = "telco" | "ewallet";

// ---- pure helpers (no db) ----

export interface AgentLoad {
  id: string;
  status: "available" | "offline";
  maxSlots: number;
  active: number;
}

export const freeSlots = (a: AgentLoad) => (a.status === "available" ? Math.max(0, a.maxSlots - a.active) : 0);

/** The available agent with a free slot and the lightest load; null means the chat waits. */
export function chooseAgent(agents: AgentLoad[]): string | null {
  const open = agents.filter((a) => freeSlots(a) > 0).sort((a, b) => a.active - b.active || a.id.localeCompare(b.id));
  return open[0]?.id ?? null;
}

/**
 * For a chat that takes no slot (Email, docs/agent-activity.md section 6): the available agent who takes chats at all (maxSlots above 0,
 * so never a reviewer) with the lightest load, even when every slot is busy. Null only when nobody is available.
 */
export function chooseAgentWithoutSlot(agents: AgentLoad[]): string | null {
  const open = agents.filter((a) => a.status === "available" && a.maxSlots > 0).sort((a, b) => a.active - b.active || a.id.localeCompare(b.id));
  return open[0]?.id ?? null;
}

// ---- db helpers (Phase 4 calls assignWaitingChats when a chat closes) ----

/** The agent's chats that hold a slot: not 'ended', on a channel that takes a slot (an email never does). */
export function activeCount(db: Db, agentId: string, world?: World): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.chats)
    .where(and(eq(schema.chats.agentId, agentId), ne(schema.chats.section, "ended"), inArray(schema.chats.channel, SLOT_CHANNELS), world ? eq(schema.chats.world, world) : undefined))
    .get();
  return row?.n ?? 0;
}

/** Slots and Available are per world: the same person can be Available in Live and Offline in the Simulator. */
export function agentLoads(db: Db, world: World = "telco"): AgentLoad[] {
  return db
    .select()
    .from(schema.agents)
    .all()
    .map((a) => ({ id: a.id, status: world === "ewallet" ? a.liveStatus : a.status, maxSlots: a.maxSlots, active: activeCount(db, a.id, world) }));
}

type ChatRow = typeof schema.chats.$inferSelect;

/** A chat that takes a slot needs a free one; one that does not (Email) goes to the lightest available agent. */
const pickAgent = (chat: ChatRow, loads: AgentLoad[]) => (channelRules(chat.channel).takesSlot ? chooseAgent(loads) : chooseAgentWithoutSlot(loads));

function assign(db: Db, chat: ChatRow, agentId: string): Event {
  // Live (e-wallet) chats and channels with no Pulse Check (Email) go straight to Active Chats: the customer has already written.
  const section = chat.world === "ewallet" || !channelRules(chat.channel).pulseCheck ? "active" : "pulse";
  db.update(schema.chats).set({ agentId, section }).where(eq(schema.chats.id, chat.id)).run();
  return { type: "chat.assigned", chatId: chat.id, agentId, section };
}

/** Assign one waiting chat if an available agent can take it (a free slot, or no slot needed). Returns the event to publish, or null. */
export function tryAssign(db: Db, chatId: string): Event | null {
  const chat = db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!chat || chat.agentId || chat.section === "ended") return null;
  const agentId = pickAgent(chat, agentLoads(db, chat.world));
  return agentId ? assign(db, chat, agentId) : null;
}

/** Fill free slots with waiting chats, oldest first, and hand any waiting email to an available agent. Optionally only for one agent. */
export function assignWaitingChats(db: Db, onlyAgent?: string, world: World = "telco"): Event[] {
  const waiting = db
    .select()
    .from(schema.chats)
    .where(and(isNull(schema.chats.agentId), ne(schema.chats.section, "ended"), eq(schema.chats.world, world)))
    .orderBy(asc(schema.chats.createdAt), sql`rowid`)
    .all();
  const events: Event[] = [];
  for (const chat of waiting) {
    const loads = agentLoads(db, world).filter((a) => !onlyAgent || a.id === onlyAgent);
    const agentId = pickAgent(chat, loads);
    // A slot chat that finds no free slot waits; a later email in the queue can still be handed out.
    if (agentId) events.push(assign(db, chat, agentId));
  }
  return events;
}
