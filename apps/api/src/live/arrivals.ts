import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { accountLabel, generateIdentity, pickPersona, type LiveIdentity, type LivePersona, type Taken } from "@dairis/scenarios";
import type { z } from "zod";
import type { LiveNextResponse } from "@dairis/contracts";
import { PlayCustomerOut, type PlayCustomerInput } from "../ai/types.js";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { parseHandover } from "../airis/scripts.js";
import { patchState } from "../airis/state.js";
import { serialQueue } from "../quality/format.js";
import { LIVE_CUSTOMER_PREFIX } from "./world.js";
import { createLiveHistory } from "./history.js";

/** Live mode arrivals (docs/live-ewallet.md section 4). The API creates the customer and the chat; the simulator posts the opener through the WhatsApp webhook. */

export const BUDGET_NOTICE = "Live AI budget reached for today. New customers are paused.";
const DEFAULT_MAX_CUSTOMERS = 12;
const DEFAULT_BUDGET_RM = 10;
const KL = "Asia/Kuala_Lumpur";

const num = (v: string | number | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);

/** The start of today in Malaysia time, as an ISO string comparable with the stored timestamps. */
export function startOfDayKl(now: Date): string {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: KL }).format(now);
  return new Date(`${ymd}T00:00:00+08:00`).toISOString();
}

/** LIVE_PERSONA_ORDER as a list of persona ids (empty when unset). An unknown id throws, so the API fails at startup with a clear message. */
export function parsePersonaOrder(value: string | undefined, personas: Array<{ id: string }>): string[] {
  const ids = (value ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const known = personas.map((p) => p.id);
  const bad = ids.filter((id) => !known.includes(id));
  if (bad.length) throw new Error(`LIVE_PERSONA_ORDER names unknown persona id${bad.length > 1 ? "s" : ""} ${bad.join(", ")}. Known ids: ${known.join(", ")}.`);
  return ids;
}

export type NoArrival = "disabled" | "offline" | "full" | "gap" | "daily_limit" | "budget";
export type Arrival = z.infer<typeof LiveNextResponse>;

export class LiveArrivals {
  private nextAt = 0;
  private budgetNoted = "";
  private queue = serialQueue();

  /** clock and rand are injectable for the tests. */
  constructor(
    private ctx: AppContext,
    private clock: () => number = () => Date.now(),
    private rand: () => number = Math.random,
  ) {
    this.order = parsePersonaOrder(ctx.env.LIVE_PERSONA_ORDER, ctx.scenarios.live.personas);
  }
  private order: string[];

  setClock(clock: () => number) {
    this.clock = clock;
  }
  setRand(rand: () => number) {
    this.rand = rand;
  }

  get agentId() {
    return this.ctx.env.LIVE_AGENT_ID?.trim() || "chiew";
  }
  get maxCustomers() {
    return Math.floor(num(this.ctx.env.LIVE_MAX_CUSTOMERS, DEFAULT_MAX_CUSTOMERS));
  }
  get budgetRm() {
    return num(this.ctx.env.LIVE_DAILY_BUDGET_RM, DEFAULT_BUDGET_RM);
  }
  /** Seconds between two arrivals: 20 to 40 unless the environment says otherwise. */
  get gapSeconds(): [number, number] {
    const lo = num(this.ctx.env.LIVE_ARRIVAL_MIN_SECONDS, 20);
    return [lo, Math.max(lo, num(this.ctx.env.LIVE_ARRIVAL_MAX_SECONDS, 40))];
  }

  /** Live AI cost today in RM: every metered call on an e-wallet chat. */
  spentTodayRm(now = new Date(this.clock())): number {
    const from = startOfDayKl(now);
    const ids = this.ctx.db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.world, "ewallet"));
    const row = this.ctx.db
      .select({ s: sql<number>`coalesce(sum(${schema.aiUsage.costRm}), 0)` })
      .from(schema.aiUsage)
      .where(and(gte(schema.aiUsage.at, from), inArray(schema.aiUsage.chatId, ids)))
      .get();
    return row?.s ?? 0;
  }

  budgetReached(now = new Date(this.clock())): boolean {
    return this.spentTodayRm(now) >= this.budgetRm;
  }

  /** The line the inbox shows while the budget is used up. */
  notice(): string | null {
    return this.ctx.env.LIVE_PRODUCTION_ENABLED === "true" && this.budgetReached() ? BUDGET_NOTICE : null;
  }

  private createdToday(now: Date): number {
    return this.ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).where(and(eq(schema.chats.world, "ewallet"), gte(schema.chats.createdAt, startOfDayKl(now)))).get()!.n;
  }

  /** The reason no customer is due now, or null when one is. */
  why(now = new Date(this.clock())): NoArrival | null {
    if (this.ctx.env.LIVE_PRODUCTION_ENABLED !== "true") return "disabled";
    const agent = this.ctx.db.select().from(schema.agents).where(eq(schema.agents.id, this.agentId)).get();
    if (!agent || agent.liveStatus !== "available") return "offline";
    const open = this.ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).where(and(eq(schema.chats.world, "ewallet"), ne(schema.chats.section, "ended"))).get()!.n;
    if (open >= agent.maxSlots + 1) return "full";
    if (this.createdToday(now) >= this.maxCustomers) return "daily_limit";
    if (this.budgetReached(now)) {
      const day = startOfDayKl(now);
      if (this.budgetNoted !== day) {
        this.budgetNoted = day;
        writeAudit(this.ctx.db, { actor: "airis", action: "live.budget_reached", payload: { budgetRm: this.budgetRm, spentRm: Math.round(this.spentTodayRm(now) * 100) / 100 } });
      }
      return "budget";
    }
    if (this.clock() < this.nextAt) return "gap";
    return null;
  }

  /** Creates the next customer and chat if one is due. Calls are serialised, so two requests cannot both create one. */
  next(): Promise<Arrival | { none: NoArrival }> {
    return this.queue(async () => {
      const reason = this.why();
      if (reason) return { none: reason };
      return this.create();
    });
  }

  private takenValues(): Taken {
    const rows = this.ctx.db.select({ n: schema.customers.nameFull, p: schema.customers.phoneFull, r: schema.customers.nricFull }).from(schema.customers).all();
    const digits = (s: string) => s.replace(/\D/g, "");
    return { names: new Set(rows.map((r) => r.n)), phones: new Set(rows.map((r) => digits(r.p))), nrics: new Set(rows.map((r) => digits(r.r))) };
  }

  private async create(): Promise<Arrival> {
    const { ctx } = this;
    const live = ctx.scenarios.live;
    // LIVE_PERSONA_ORDER: the Nth Live chat ever created gets the Nth id of the list, round and round. Counted from the database, so a restart carries on.
    const sequence = this.order.length ? ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).where(eq(schema.chats.world, "ewallet")).get()!.n : 0;
    const ordered = this.order.length ? live.personas.find((p) => p.id === this.order[sequence % this.order.length]) : undefined;
    const persona = ordered ?? pickPersona(live, this.rand);
    const identity = generateIdentity(live, this.rand, this.takenValues());
    const now = new Date(this.clock()).toISOString();

    const customers = ctx.db.select({ n: sql<number>`count(*)` }).from(schema.customers).where(sql`${schema.customers.id} like ${`${LIVE_CUSTOMER_PREFIX}%`}`).get()!.n;
    let n = customers + 1;
    while (ctx.db.select({ id: schema.customers.id }).from(schema.customers).where(eq(schema.customers.id, `${LIVE_CUSTOMER_PREFIX}${String(n).padStart(4, "0")}`)).get()) n++;
    const customerId = `${LIVE_CUSTOMER_PREFIX}${String(n).padStart(4, "0")}`;
    let m = ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).where(eq(schema.chats.world, "ewallet")).get()!.n + 1001;
    while (ctx.db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.id, `L-${m}`)).get()) m++;
    const chatId = `L-${m}`;

    ctx.db.insert(schema.customers).values({ id: customerId, nameMasked: identity.maskedName, nameFull: identity.fullName, nricMasked: identity.nricMasked, nricFull: identity.nricFull, phoneMasked: identity.phoneMasked, phoneFull: identity.phoneFull, account: accountLabel(live, persona), address: null, accountNo: null, email: identity.email, passportMasked: null, passportFull: null }).run();
    // Customer history (docs/live-ewallet.md): the persona's earlier contacts and tickets, written before anything reads this customer's scenario.
    createLiveHistory(ctx, customerId, persona, this.clock());
    ctx.db.insert(schema.chats).values({ id: chatId, customerId, agentId: null, scenarioId: persona.id, world: "ewallet", section: "warm", step: 0, verified: false, emotion: null, closeReason: null, caseAction: null, createdAt: now }).run();
    patchState(ctx.db, chatId, { livePace: identity.replyPace });

    const { opener, source } = await this.openerFor(chatId, persona, identity);
    const [lo, hi] = this.gapSeconds;
    this.nextAt = this.clock() + (lo + this.rand() * (hi - lo)) * 1000;
    writeAudit(ctx.db, { actor: "simulator", action: "live.customer_arrived", target: chatId, payload: { persona: persona.id, type: persona.type, customerId, opener: source } });
    return { chatId, opener, from: identity.phoneFull.replace(/\D/g, ""), name: identity.fullName, pace: identity.replyPace };
  }

  /** The opener is a play_customer call with an empty transcript. When the call fails, a random opener from the YAML. */
  private async openerFor(chatId: string, persona: LivePersona, identity: LiveIdentity): Promise<{ opener: string; source: "model" | "fallback" }> {
    const fallback = () => ({ opener: persona.openers[Math.min(persona.openers.length - 1, Math.floor(this.rand() * persona.openers.length))], source: "fallback" as const });
    try {
      const input: PlayCustomerInput = playCustomerInput(this.ctx, persona, identity, 0, []);
      const run = await this.ctx.ai.run("play_customer", { ...input, scenarioId: persona.id, step: 0 }, PlayCustomerOut, { chatId, actor: "simulator" });
      const text = run.output.text.trim();
      if (!text || run.confidence <= 0) return fallback();
      return { opener: text.slice(0, 1000), source: "model" };
    } catch {
      return fallback();
    }
  }
}

/** The play_customer input for an e-wallet customer: the persona, the masked identity and the transcript. Never a full NRIC or phone number. */
export function playCustomerInput(ctx: AppContext, persona: LivePersona, identity: Pick<LiveIdentity, "maskedName" | "phoneMasked" | "nricMasked">, repliesSoFar: number, transcript: PlayCustomerInput["transcript"]): PlayCustomerInput {
  const handover = parseHandover(persona.handoverSummary);
  return {
    scenarioId: persona.id,
    step: 0,
    customerName: identity.maskedName,
    phoneMasked: identity.phoneMasked,
    nricMasked: identity.nricMasked,
    intent: handover.intent,
    handoverSummary: persona.handoverSummary,
    journey: persona.lastConversation,
    repliesSoFar,
    transcript,
    world: "ewallet",
    persona: { label: persona.label, type: persona.type, goal: persona.goal, temperament: persona.temperament, facts: persona.facts, brand: ctx.scenarios.live.brand.name, wallet: persona.tier },
  };
}
