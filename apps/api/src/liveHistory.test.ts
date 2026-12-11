import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { CloseChatResponse, Journey, LiveHistoryCreated, LiveNextResponse, OpenCaseResponse, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { liveIssues, loadScenarios } from "@dairis/scenarios";
import { hashPassword } from "./auth/livePassword.js";
import { applyCaseAction } from "./airis/cases.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { freshDb, waPayload } from "./testing.js";

/** Live customer history (docs/live-ewallet.md, Customer History): earlier contacts and tickets per persona, Reopen and Follow-Up in Live. Throwaway password, fictional customers, Mock provider, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-history";
const BASE_ENV: AppEnv = {
  AI_PROVIDER: "mock",
  HEARTBEAT_MS: 15000,
  AIRIS_AUTO_DELAY_MS: 30000,
  CHAT_REMINDERS: "off",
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
  LIVE_MAX_CUSTOMERS: "20",
};

beforeAll(() => { freshDb(); }, 120_000);

let app: App;
afterEach(async () => {
  await app?.close();
});

async function boot(env: AppEnv = {}): Promise<App> {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: { ...BASE_ENV, ...env } });
  return app;
}
const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });
const auditRows = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const ticket = (id: string) => app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get();
const liveToken = async () => Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;

/** Boots with LIVE_PERSONA_ORDER and brings in the next customer, assigned to the Live agent. */
async function goLive(order: string) {
  await boot({ LIVE_PERSONA_ORDER: order });
  const live = await liveToken();
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  return { live, arrive: () => arrive(live) };
}
async function arrive(live: string) {
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!;
  const journey = async () => Journey.parse((await get(`/v1/customers/${chat.customerId}/journey`, live)).json());
  return { a, chatId: a.chatId, customerId: chat.customerId, journey };
}

describe("Live customer history on arrival", () => {
  it("abusive_reload: the earlier contacts and the closed Reload Investigation are written, dated before the arrival, and audited", async () => {
    const { live, arrive } = await goLive("abusive_reload");
    const before = Date.now();
    const { customerId, journey } = await arrive();
    const contacts = app.ctx.db.select().from(schema.contacts).where(eq(schema.contacts.customerId, customerId)).all();
    expect(contacts.map((c) => c.channel)).toEqual(["WhatsApp self-service", "WhatsApp"]);
    expect(contacts.map((c) => c.ticketId)).toEqual([null, "DEMO-910201"]);
    const t = ticket("DEMO-910201")!;
    expect(t).toMatchObject({ customerId, status: "resolved", category: "Reload › Reload Investigation" });
    // Relative to the arrival: opened 1 day before it, closed 20 hours before it.
    expect(Math.abs(before - Date.parse(t.openedAt) - 86_400_000)).toBeLessThan(60_000);
    expect(Math.abs(before - Date.parse(t.closedAt!) - 20 * 3_600_000)).toBeLessThan(60_000);
    const audit = auditRows("live.history_created");
    expect(audit.map((r) => r.target)).toEqual([customerId]);
    expect(LiveHistoryCreated.parse(JSON.parse(audit[0].payload!))).toEqual({ customerId, persona: "abusive_reload", contacts: 2, tickets: [{ yamlId: "DEMO-910201", ticketId: "DEMO-910201", status: "resolved" }] });

    const j = await journey();
    expect(j.contacts.map((c) => [c.channel, c.ticketId, c.ticketStatus])).toEqual([["WhatsApp self-service", null, null], ["WhatsApp", "DEMO-910201", "resolved"]]);
    expect(j.summary).toEqual({ contacts: 3, channels: 1, days: expect.any(Number) });
    expect(j.summary!.days).toBeGreaterThanOrEqual(1);
    expect(j.summary!.days).toBeLessThanOrEqual(3);
    expect(j.caseCheck).toMatchObject({ verdict: "Reopened Case", action: "reopen", linkedTicket: "DEMO-910201", linkedTicketStatus: "resolved", confidence: 0.93 });
    expect(j.caseCheck!.reasons[0]).toMatch(/reported yesterday/);
  });

  it("a persona without history writes nothing and stays a New Case", async () => {
    const { live, arrive } = await goLive("inquiry_limit");
    const { customerId, journey } = await arrive();
    expect(app.ctx.db.select().from(schema.contacts).where(eq(schema.contacts.customerId, customerId)).all()).toEqual([]);
    expect(app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.customerId, customerId)).all()).toEqual([]);
    expect(auditRows("live.history_created")).toEqual([]);
    const j = await journey();
    expect(j.contacts).toEqual([]);
    expect(j.caseCheck).toMatchObject({ verdict: "New Case", action: "new" });
    void live;
  });

  it("a second customer of the same persona gets the next free ticket id, and their Case Check and button name it", async () => {
    const { live, arrive } = await goLive("abusive_reload");
    const first = await arrive();
    const second = await arrive();
    expect((await first.journey()).caseCheck!.linkedTicket).toBe("DEMO-910201");
    const j2 = await second.journey();
    expect(j2.caseCheck).toMatchObject({ action: "reopen", linkedTicket: "DEMO-910202", linkedTicketStatus: "resolved" });
    expect(j2.contacts[1]).toMatchObject({ ticketId: "DEMO-910202", summary: expect.stringContaining("DEMO-910202") });
    expect(ticket("DEMO-910202")).toMatchObject({ customerId: second.customerId, status: "resolved" });
    expect(ticket("DEMO-910201")!.customerId).toBe(first.customerId);
    const opened = OpenCaseResponse.parse((await post(`/v1/chats/${second.chatId}/case`, { action: "reopen" }, live)).json());
    expect(opened).toMatchObject({ caseAction: "reopen", ticketId: "DEMO-910202", ticketStatus: "open" });
    expect(ticket("DEMO-910201")!.status).toBe("resolved");
  });
});

describe("Case Check buttons accept the persona's verdict", () => {
  it("Reopen: abusive_reload reopens its closed Reload Investigation, Agent Brief says so, and the abuse close holds the survey", async () => {
    const { live, arrive } = await goLive("abusive_reload");
    const { chatId } = await arrive();
    expect((await post(`/v1/chats/${chatId}/case`, { action: "new" }, live)).statusCode).toBe(409);
    expect((await post(`/v1/chats/${chatId}/case`, { action: "follow_up" }, live)).statusCode).toBe(409);
    const opened = OpenCaseResponse.parse((await post(`/v1/chats/${chatId}/case`, { action: "reopen" }, live)).json());
    expect(opened).toMatchObject({ caseAction: "reopen", ticketId: "DEMO-910201", ticketStatus: "open", alreadyOpen: false });
    expect(ticket("DEMO-910201")).toMatchObject({ status: "open", closedAt: null });
    expect(JSON.parse(auditRows("case.opened")[0].payload!)).toEqual({ action: "reopen", ticketId: "DEMO-910201", linkedTicket: null });
    const panel = (await get(`/v1/chats/${chatId}/airis`, live)).json();
    expect(panel.brief.soFar).toContain("Case DEMO-910201 reopened");
    const closed = CloseChatResponse.parse((await post(`/v1/chats/${chatId}/close`, { reason: "abuse_policy" }, live)).json());
    expect(closed).toMatchObject({ caseAction: "reopen", ticketId: "DEMO-910201", survey: { status: "held" } });
  });

  it("Follow-Up: scam_victim attaches to its open dispute, the Agent Brief lists the open ticket, and a no-response close holds the survey", async () => {
    const { live, arrive } = await goLive("scam_victim");
    const { chatId, journey } = await arrive();
    const j = await journey();
    expect(j.caseCheck).toMatchObject({ verdict: "Follow-Up on Open Case", action: "follow_up", linkedTicket: "DEMO-930301", linkedTicketStatus: "open" });
    expect(j.contacts).toEqual([expect.objectContaining({ channel: "In-app form", ticketId: "DEMO-930301", ticketStatus: "open" })]);
    expect(j.summary).toMatchObject({ contacts: 2, channels: 2, days: 0 });
    const panel = (await get(`/v1/chats/${chatId}/airis`, live)).json();
    expect(panel.handover.openTickets).toEqual([{ id: "DEMO-930301", title: "Dispute · RM 1,200 DuitNow transfer", status: "open" }]);
    expect(panel.handover.lastConversation).toMatch(/DEMO-930301/);
    expect((await post(`/v1/chats/${chatId}/case`, { action: "new" }, live)).statusCode).toBe(409);
    const opened = OpenCaseResponse.parse((await post(`/v1/chats/${chatId}/case`, { action: "follow_up" }, live)).json());
    expect(opened).toMatchObject({ caseAction: "follow_up", ticketId: "DEMO-930301", ticketStatus: "open" });
    expect((await get(`/v1/chats/${chatId}/airis`, live)).json().brief.soFar).toContain("Attached to case DEMO-930301");
    const closed = CloseChatResponse.parse((await post(`/v1/chats/${chatId}/close`, { reason: "no_response" }, live)).json());
    expect(closed).toMatchObject({ caseAction: "follow_up", ticketId: "DEMO-930301", survey: { status: "held" } });
    expect(ticket("DEMO-930301")!.status).toBe("open");
  });

  it("Follow-Up closed as Resolved resolves the linked ticket and sends the survey for it", async () => {
    const { live, arrive } = await goLive("waiver_repeat");
    const { chatId } = await arrive();
    const closed = CloseChatResponse.parse((await post(`/v1/chats/${chatId}/close`, { reason: "resolved" }, live)).json());
    expect(closed).toMatchObject({ caseAction: "follow_up", ticketId: "DEMO-920401", survey: { status: "sent" } });
    expect(ticket("DEMO-920401")!.status).toBe("resolved");
    expect(auditRows("case.opened")).toEqual([]);
  });

  it("the assignment event carries the persona's Case Check", async () => {
    const { arrive } = await goLive("waiver_repeat");
    const { chatId } = await arrive();
    await app.ctx.engine.settled();
    const row = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get()!;
    expect(JSON.parse(row.state).caseCheck).toMatchObject({ action: "follow_up", linkedTicket: "DEMO-920401" });
  });
});

describe("the Simulator is unchanged", () => {
  it("a Live history arrival does not move the Simulator's generated ticket ids or its journeys", async () => {
    await boot();
    const nadia = () => applyCaseAction(app.ctx, { customerId: "cus-nadia", agentId: "chiew" }, { action: "new", reasons: [], confidence: 0.9, verdict: "New Case", tone: "ok" }, null, "open", new Date().toISOString()).ticketId;
    const meiBefore = (await get("/v1/customers/cus-mei/journey")).json();
    const expected = nadia();
    await app.close();
    const { live, arrive } = await goLive("abusive_reload");
    await arrive();
    expect(auditRows("live.history_created")).toHaveLength(1);
    expect(nadia()).toBe(expected);
    expect((await get("/v1/customers/cus-mei/journey")).json()).toEqual(meiBefore);
    void live;
  });
});

describe("history validation (liveIssues)", () => {
  const s = loadScenarios();
  const issuesWith = (id: string, mut: (p: (typeof s.live.personas)[number]) => void) => {
    const live = structuredClone(s.live);
    mut(live.personas.find((p) => p.id === id)!);
    return liveIssues(live, s.kb);
  };
  it("passes the shipped file, and gives history to the reopen and follow-up personas", () => {
    expect(liveIssues(s.live, s.kb)).toEqual([]);
    const verdicts = Object.fromEntries(s.live.personas.map((p) => [p.id, p.caseCheck.verdict]));
    expect(verdicts).toMatchObject({ abusive_reload: "Reopened Case", waiver_repeat: "Follow-Up on Open Case", scam_victim: "Follow-Up on Open Case", inquiry_limit: "New Case" });
  });
  it("flags a ticket id used twice", () => {
    expect(issuesWith("scam_victim", (p) => { p.history!.tickets[0].id = "DEMO-910201"; p.history!.contacts[0].ticket = "DEMO-910201"; p.caseCheck.explanation = p.caseCheck.explanation.replace(/DEMO-930301/g, "DEMO-910201"); })).toEqual([expect.stringMatching(/history ticket DEMO-910201 is used more than once/)]);
  });
  it("flags a reopen without a closed ticket and a follow-up without an open one", () => {
    expect(issuesWith("abusive_reload", (p) => { p.history!.tickets[0].status = "open"; delete p.history!.tickets[0].closed; })).toEqual([expect.stringMatching(/abusive_reload caseCheck is a reopen, so its Verdict line must name a closed/)]);
    expect(issuesWith("waiver_repeat", (p) => { p.history!.tickets[0].status = "resolved"; p.history!.tickets[0].closed = "100d"; })).toEqual([expect.stringMatching(/waiver_repeat caseCheck is a follow-up/)]);
    expect(issuesWith("inquiry_limit", (p) => { p.caseCheck.verdict = "Reopened Case"; })).toEqual([expect.stringMatching(/inquiry_limit caseCheck is a reopen/)]);
  });
  it("flags a contact that cites an unknown ticket, a ticket no contact cites, a bad closed time, and an explanation naming another ticket", () => {
    expect(issuesWith("waiver_repeat", (p) => { p.history!.contacts[0].ticket = "DEMO-999998"; })).toEqual(expect.arrayContaining([expect.stringMatching(/cites unknown ticket DEMO-999998/), expect.stringMatching(/DEMO-920401 is not cited by any contact/)]));
    expect(issuesWith("abusive_reload", (p) => { p.history!.tickets[0].closed = "3d"; })).toEqual([expect.stringMatching(/needs a closed time no earlier than its opened time/)]);
    expect(issuesWith("waiver_repeat", (p) => { p.history!.tickets[0].closed = "1d"; })).toEqual([expect.stringMatching(/is open, so it has no closed time/)]);
    expect(issuesWith("inquiry_duitnow", (p) => { p.caseCheck.explanation += "\nSee DEMO-104233."; })).toEqual([expect.stringMatching(/inquiry_duitnow caseCheck names DEMO-104233/)]);
  });
});
