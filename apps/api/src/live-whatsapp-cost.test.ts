import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { LiveNextResponse, Session, WaBaseline, WaInterventionList, WaLiveBaseline, WaLiveOverview, WaLiveReconciliation, WaLiveRoi, WaLlmCallList, WaOverview, WaReconciliation, WaRoi, WaServiceMessageList } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { klMonth, logIntervention } from "./replies/history.js";
import { freshDb, PHONES, waPayload } from "./testing.js";

/** WhatsApp Cost in Live (docs/live-ewallet.md "WhatsApp Cost"): each world sees only its own traffic, and Live sends are metered. Throwaway password, fictional customers, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-wa";
const ENV: AppEnv = {
  AI_PROVIDER: "mock",
  HEARTBEAT_MS: 15000,
  AIRIS_AUTO_DELAY_MS: 30000,
  CHAT_REMINDERS: "off",
  KEEP_WARM: "off",
  SEND_PAUSE: "off",
  NEXT_STEP_CHECK: "off",
  REPLY_CONSOLIDATION: "off",
  SMTP_HOST: "",
  MAILPIT_API: "http://127.0.0.1:1",
  LIVE_PRODUCTION_ENABLED: "true",
  LIVE_USERNAME: USER,
  LIVE_PASSWORD_HASH: hashPassword(PASSWORD),
  LIVE_ARRIVAL_MIN_SECONDS: "0",
  LIVE_ARRIVAL_MAX_SECONDS: "0",
  // A calm persona: a rude one would schedule a warning and the test would wait for it.
  LIVE_PERSONA_ORDER: "inquiry_limit",
};

beforeAll(() => { freshDb(); }, 120_000);
let app: App;
afterEach(async () => { await app?.close(); });
async function boot() {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: ENV });
}

const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });
const json = async (url: string, token?: string) => {
  const r = await get(url, token);
  expect(r.statusCode, url).toBe(200);
  return r.json();
};
const audits = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const liveToken = async () => Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;
const simToken = async () => Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json()).token;

/** A Live customer arrives and the agent replies once. Returns the chat id and the reply text. */
async function liveReply(live: string, text = "Thanks for waiting, I am checking your wallet limit for you now.") {
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  const sent = await post(`/v1/chats/${a.chatId}/messages`, { text }, live);
  expect(sent.statusCode).toBe(200);
  expect(sent.json().message.text).toBe(text);
  await app.ctx.engine.settled();
  return { chatId: a.chatId, text };
}

/** A Simulator chat (Nadia) with one agent reply. Returns its id. */
async function telcoReply(sim: string) {
  await post("/v1/agents/chiew/status", { status: "available" }, sim);
  const r = await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hi, I am travelling soon and need roaming."));
  const chatId = r.json().results[0].chatId as string;
  const sent = await post(`/v1/chats/${chatId}/messages`, { text: "Let me look at the roaming passes for you." }, sim);
  // The reply is metered when it is posted; Airis's own scripted follow-ups wait AIRIS_AUTO_DELAY_MS and are not needed here.
  expect(sent.statusCode).toBe(200);
  return chatId;
}

/** Everything the Simulator WhatsApp Cost tab reads, as JSON. */
async function telcoView(sim: string) {
  return {
    overview: WaOverview.parse(await json("/v1/whatsapp-cost/overview", sim)),
    roi: WaRoi.parse(await json("/v1/whatsapp-cost/roi", sim)),
    baseline: WaBaseline.parse(await json("/v1/whatsapp-cost/baseline", sim)),
    recon: WaReconciliation.parse(await json("/v1/whatsapp-cost/reconciliation", sim)),
    interventions: WaInterventionList.parse(await json("/v1/whatsapp-cost/interventions", sim)).total,
    llm: WaLlmCallList.parse(await json("/v1/whatsapp-cost/llm-calls", sim)).total,
    service: WaServiceMessageList.parse(await json("/v1/whatsapp-cost/service-messages", sim)).total,
  };
}

describe("Live with no traffic yet", () => {
  it("shows an honest empty state: no months, no baseline, no invoice, empty logs", async () => {
    await boot();
    const live = await liveToken();
    const brand = app.ctx.scenarios.live.brand;
    const o = WaLiveOverview.parse(await json("/v1/whatsapp-cost/overview", live));
    expect(o).toMatchObject({ world: "ewallet", measured: true, months: [], queues: [brand.team], numbers: [{ id: brand.whatsapp.id, number: brand.whatsapp.number }], noBaseline: brand.whatsapp.noBaseline, empty: brand.whatsapp.empty });
    expect(o.numbers.some((n) => n.id.startsWith("KM-"))).toBe(false);
    expect(WaLiveBaseline.parse(await json("/v1/whatsapp-cost/baseline", live))).toEqual({ world: "ewallet", locked: false, baseline: null, note: brand.whatsapp.noBaseline });
    const roi = WaLiveRoi.parse(await json("/v1/whatsapp-cost/roi", live));
    expect(roi.baseline).toBeNull();
    expect(roi.monthly).toEqual([]);
    expect(roi.lines.every((l) => l.value === 0)).toBe(true);
    expect(roi.lines.map((l) => l.key)).not.toContain("payback");
    expect(WaLiveReconciliation.parse(await json("/v1/whatsapp-cost/reconciliation", live)).rows).toEqual([]);
    for (const k of ["interventions", "llm-calls", "service-messages"]) expect((await json(`/v1/whatsapp-cost/${k}`, live)).total, k).toBe(0);
  });

  it("refuses a baseline change with 409 and audits it with the world", async () => {
    await boot();
    const live = await liveToken();
    const r = await app.inject({ method: "PUT", url: "/v1/whatsapp-cost/baseline", payload: { months: ["2026-12"] }, headers: { authorization: `Bearer ${live}` } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "There is no baseline for Live" });
    const rows = audits("whatsapp_cost.baseline_change_refused");
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload!)).toMatchObject({ world: "ewallet" });
  });

  it("checks the queue filter against the Live queue only", async () => {
    await boot();
    const live = await liveToken();
    expect((await get("/v1/whatsapp-cost/overview?queue=Kirana%20Care%20EN", live)).statusCode).toBe(400);
    expect((await get(`/v1/whatsapp-cost/overview?queue=${encodeURIComponent(app.ctx.scenarios.live.brand.team)}`, live)).statusCode).toBe(200);
  });
});

describe("Live sends are metered", () => {
  it("meters each Live reply as a service message on the Sutera Pay number, in the month it was sent, with the Live LLM calls", async () => {
    await boot();
    const live = await liveToken();
    const { chatId, text } = await liveReply(live);
    const month = klMonth(new Date().toISOString());
    const wa = app.ctx.scenarios.live.brand.whatsapp;

    const s = WaServiceMessageList.parse(await json("/v1/whatsapp-cost/service-messages", live));
    expect(s.total).toBeGreaterThanOrEqual(1);
    expect(s.items.every((m) => m.conversationId === chatId && m.numberId === wa.id && m.month === month && m.queue === app.ctx.scenarios.live.brand.team)).toBe(true);
    const reply = s.items.find((m) => m.sender === "agent" && m.text === text)!;
    expect(reply).toMatchObject({ avoidableRule: null, charged: false });

    const o = WaLiveOverview.parse(await json("/v1/whatsapp-cost/overview", live));
    expect(o.months.map((m) => m.month)).toEqual([month]);
    const m = o.months[0];
    expect(m).toMatchObject({ conversations: 1, serviceMessages: s.total, freeUsed: s.total, charged: 0, metaCostRm: 0, messagesAvoided: 0 });
    expect(m.monthLabel).toMatch(/^[A-Z][a-z]{2} \d{4}$/);

    // The LLM calls are the Live chat's ai_usage rows, and never the model playing the customer.
    const usage = app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, chatId)).all();
    const agentSide = usage.filter((u) => !["play_customer", "survey_reply"].includes(u.task));
    expect(agentSide.length).toBeGreaterThan(0);
    const l = WaLlmCallList.parse(await json("/v1/whatsapp-cost/llm-calls", live));
    expect(l.total).toBe(agentSide.length);
    expect(l.items.every((c) => c.chatId === chatId && c.live && c.task !== "play_customer")).toBe(true);
    expect(m.llm.calls + m.llm.cacheHits).toBe(agentSide.length);
    expect(m.llm.costRm).toBeCloseTo(agentSide.reduce((a, u) => a + u.costRm, 0), 4);

    const roi = WaLiveRoi.parse(await json("/v1/whatsapp-cost/roi", live));
    expect(roi.lines.find((x) => x.key === "service_messages")!.value).toBe(s.total);
    const rc = WaLiveReconciliation.parse(await json("/v1/whatsapp-cost/reconciliation", live));
    expect(rc.rows).toEqual([{ month, monthLabel: m.monthLabel, numberId: wa.id, counted: 0, countedRm: 0, status: "no_invoice", statusLabel: wa.noInvoiceLabel }]);
  });

  it("applies the locked avoidable rules to Live replies: a greeting only, then a reply within 10 s", async () => {
    await boot();
    const live = await liveToken();
    const { chatId } = await liveReply(live, "Hello!");
    const sent = await post(`/v1/chats/${chatId}/messages`, { text: "I am checking your wallet tier and limit for you right now." }, live);
    expect(sent.statusCode).toBe(200);
    const s = WaServiceMessageList.parse(await json("/v1/whatsapp-cost/service-messages?avoidable=true", live));
    expect(s.items.map((i) => i.avoidableRule).sort()).toEqual(["greeting_only", "merge"]);
    expect(WaLiveOverview.parse(await json("/v1/whatsapp-cost/overview", live)).months[0].avoidableReplies).toBe(2);
  });

  it("logs held and consolidated sends of a Live chat in the Live intervention log only", async () => {
    await boot();
    const live = await liveToken();
    const sim = await simToken();
    const { chatId } = await liveReply(live);
    const before = WaInterventionList.parse(await json("/v1/whatsapp-cost/interventions", sim)).total;
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get()!;
    logIntervention(app.ctx, chat, { kind: "merged_sent", rule: "merge", originals: ["One moment.", "Your limit is RM 200."], finalText: "Your limit is RM 200.", avoided: 1, actorId: "chiew", at: new Date().toISOString() });
    const l = WaInterventionList.parse(await json("/v1/whatsapp-cost/interventions", live));
    expect(l.items).toHaveLength(1);
    expect(l.items[0]).toMatchObject({ chatId, kind: "merged_sent", messagesAvoided: 1, live: true, numberId: app.ctx.scenarios.live.brand.whatsapp.id });
    expect(WaLiveOverview.parse(await json("/v1/whatsapp-cost/overview", live)).months[0].messagesAvoided).toBe(1);
    expect(WaInterventionList.parse(await json("/v1/whatsapp-cost/interventions", sim)).total).toBe(before);
    expect(WaInterventionList.parse(await json(`/v1/whatsapp-cost/interventions?chatId=${chatId}`, sim)).total).toBe(0);
  });
});

describe("world isolation, both ways", () => {
  it("Live traffic leaves every Simulator figure exactly as it was", async () => {
    await boot();
    const sim = await simToken();
    const before = await telcoView(sim);
    const live = await liveToken();
    const { chatId } = await liveReply(live);
    expect(app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, chatId)).all().length).toBeGreaterThan(0);
    expect(await telcoView(sim)).toEqual(before);
    for (const k of ["llm-calls", "interventions"]) expect((await json(`/v1/whatsapp-cost/${k}?chatId=${chatId}`, sim)).total, k).toBe(0);
    // No session at all is the telco world, as before.
    expect(WaOverview.parse(await json("/v1/whatsapp-cost/overview"))).toEqual(before.overview);
  });

  it("Simulator traffic never shows in Live", async () => {
    await boot();
    const sim = await simToken();
    const telcoChat = await telcoReply(sim);
    expect((await json(`/v1/whatsapp-cost/service-messages?numberId=KM-CARE`, sim)).items.some((m: { conversationId: string }) => m.conversationId === telcoChat)).toBe(true);
    const live = await liveToken();
    for (const k of ["interventions", "llm-calls", "service-messages"]) expect((await json(`/v1/whatsapp-cost/${k}`, live)).total, k).toBe(0);
    expect(WaLiveOverview.parse(await json("/v1/whatsapp-cost/overview", live)).months).toEqual([]);
    expect((await json(`/v1/whatsapp-cost/llm-calls?chatId=${telcoChat}`, live)).total).toBe(0);
  });

  it("exports only Live rows in Live, and audits each export with the world", async () => {
    await boot();
    const live = await liveToken();
    const { chatId } = await liveReply(live);
    const r = await get("/v1/whatsapp-cost/export/service-messages.csv", live);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^text\/csv/);
    expect(r.headers["content-disposition"]).toContain("whatsapp-cost-live-service-messages.csv");
    const lines = r.body.trim().split("\r\n");
    const total = WaServiceMessageList.parse(await json("/v1/whatsapp-cost/service-messages", live)).total;
    expect(lines).toHaveLength(total + 1);
    expect(lines.slice(1).every((l) => l.includes(chatId) && !l.includes("KM-"))).toBe(true);
    for (const k of ["interventions", "llm-calls", "roi"]) expect((await get(`/v1/whatsapp-cost/export/${k}.csv`, live)).statusCode, k).toBe(200);
    expect((await get("/v1/whatsapp-cost/export/roi.csv", live)).body.split("\r\n")[0]).toBe("﻿\"month\",\"service_messages\",\"messages_avoided\",\"meta_cost_rm\",\"llm_spend_rm\"");
    const rows = audits("whatsapp_cost.exported");
    expect(rows).toHaveLength(5);
    for (const a of rows) expect(JSON.parse(a.payload!)).toMatchObject({ world: "ewallet" });
    expect(JSON.parse(rows[0].payload!)).toMatchObject({ kind: "service-messages", rows: total });
    // A Simulator export is unchanged: no world in its audit row, the telco file name.
    const t = await get("/v1/whatsapp-cost/export/roi.csv", await simToken());
    expect(t.headers["content-disposition"]).toContain("\"whatsapp-cost-roi.csv\"");
    expect(JSON.parse(audits("whatsapp_cost.exported").at(-1)!.payload!).world).toBeUndefined();
  });
});
