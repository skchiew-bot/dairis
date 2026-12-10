import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { AirisPanel, ChatActionResponse, CloseChatResponse, EmailInbound, LiveChatWebhook, SendMessageResponse, WhatsAppWebhook } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
import { createSimulator, customerPost, whatsappPayload } from "../../simulator/src/simulator.js";
import { loadScenarios } from "@dairis/scenarios";
import { makeTestApp, TEST_SIMULATOR_KEY } from "./testing.js";
import type { App } from "./app.js";

/**
 * PHASE 4 EXIT CHECK: the API on a real port with a temp in-memory database, plus the simulator with fast timings.
 * The test plays the agent only: it follows each panel's nextAgentAction through the API. Customers are the simulator.
 */
let app: App;
let base: string;
let sim: ReturnType<typeof createSimulator>;

beforeEach(async () => {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 40 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  sim = createSimulator({ apiUrl: base, key: () => TEST_SIMULATOR_KEY, timings: { arrivalMs: 120, replyMinMs: 10, replyMaxMs: 25, gapMs: 5, reconnectMs: 50 } });
  await sim.start();
});
afterEach(async () => {
  sim.stop();
  await app.close();
});

/** The presenter (Chiew, signed in) and the simulator share the demo laptop: each call carries Chiew's session and the simulator's key. */
const call = (path: string, init?: RequestInit) => fetch(base + path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}`, [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY } });
const postJson = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
const panelOf = async (id: string) => {
  const r = await call(`/v1/chats/${id}/airis`);
  return r.ok ? AirisPanel.parse(await r.json()) : null;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the web app does: read the panel, then call the API that matches the Next Agent Action. */
async function agentTurn(id: string, closeReason: "resolved" | "pending_technician", log: string[]) {
  const p = await panelOf(id);
  if (!p || p.closed) return "done";
  if (!p.nextAgentAction) return "wait";
  log.push(p.nextAgentAction);
  switch (p.nextAgentAction) {
    case "Verify Identity":
      ChatActionResponse.parse(await (await postJson(`/v1/chats/${id}/actions`, { type: "verify_identity" })).json());
      break;
    case "Use Suggested Reply":
      expect(SendMessageResponse.parse(await (await postJson(`/v1/chats/${id}/messages`, { text: p.suggestedReply })).json()).check.result).toBe("passed");
      break;
    case "Send":
      SendMessageResponse.parse(await (await postJson(`/v1/chats/${id}/messages`, { text: p.agentDraft })).json());
      break;
    case "Use Rewrite":
      expect(SendMessageResponse.parse(await (await postJson(`/v1/chats/${id}/messages`, { text: p.agentDraft, useRewrite: true })).json()).check.result).toBe("passed");
      break;
    case "Close Chat":
      expect(p.suggestedCloseReason).toBe(closeReason);
      CloseChatResponse.parse(await (await postJson(`/v1/chats/${id}/close`, { reason: p.suggestedCloseReason })).json());
      break;
    default:
      throw new Error(`Unknown action ${p.nextAgentAction}`);
  }
  return "acted";
}

async function drive(id: string, closeReason: "resolved" | "pending_technician", log: string[]) {
  const deadline = Date.now() + 12000;
  for (;;) {
    if (Date.now() > deadline) throw new Error(`${id} did not finish: ${JSON.stringify(await panelOf(id))}`);
    const r = await agentTurn(id, closeReason, log).catch((e) => (String(e).includes("409") ? "wait" : Promise.reject(e)));
    if (r === "done") return;
    await sleep(r === "acted" ? 5 : 15);
  }
}

describe("Phase 4 exit check: the three scenarios play to their end states", () => {
  it("whatsapp payloads from the simulator match the contract", () => {
    for (const sc of loadScenarios().chats) WhatsAppWebhook.parse(whatsappPayload(sc, "x", "hello"));
  });

  it("each scenario's payload from the simulator matches its channel's contract", () => {
    const contracts = { whatsapp: WhatsAppWebhook, live_chat: LiveChatWebhook, email: EmailInbound } as const;
    for (const sc of loadScenarios().chats) contracts[sc.channel].parse(customerPost(sc, "x", "hello", true).body);
  });

  it("Nadia resolved + survey sent; Mei Ling reopened, technician booked, survey held; Jason closed under abuse policy; Priya assigned after the first close", async () => {
    const signIn = await postJson("/v1/auth/demo", { mode: "simulator" });
    expect(signIn.status).toBe(200);
    const events: string[] = [];
    app.ctx.bus.subscribe((e) => events.push(e.type));

    // set Chiew available: the simulator hears agent.status_changed and starts the customers
    expect((await postJson("/v1/agents/chiew/status", { status: "available" })).status).toBe(200);

    // three chats arrive, the fourth waits
    const started = Date.now();
    while ((await (await call("/v1/chats")).json()).chats.length < 4 && Date.now() - started < 5000) await sleep(20);
    const listed = (await (await call("/v1/chats")).json()).chats as Array<{ id: string; agentId: string | null; queued: boolean }>;
    expect(listed.map((c) => c.id).sort()).toEqual(["C-1001", "C-1002", "C-1003", "C-1004"]);

    const logs: Record<string, string[]> = { "C-1001": [], "C-1002": [], "C-1003": [], "C-1004": [] };
    const nadia = drive("C-1001", "resolved", logs["C-1001"]);
    const mei = drive("C-1002", "pending_technician", logs["C-1002"]);
    const jason = drive("C-1003", "resolved", logs["C-1003"]);
    await Promise.all([nadia, mei, jason]);

    // Priya was assigned when the first chat closed, and plays on to her own end
    await drive("C-1004", "resolved", logs["C-1004"]);
    await app.ctx.engine.settled();

    const db = app.ctx.db;
    const chat = (id: string) => db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;
    const ticket = (id: string) => db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get()!;
    // today's surveys carry the ids from surveys.yaml (earlier replies on the same ticket have other ids)
    const survey = (id: string) => db.select().from(schema.surveys).where(eq(schema.surveys.id, id)).get()!;
    const texts = (id: string) => db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all();

    // Nadia: verified, blocked promise and rewrite, new ticket, survey sent
    expect(logs["C-1001"]).toEqual(["Verify Identity", "Use Suggested Reply", "Send", "Use Rewrite", "Close Chat"]);
    expect(chat("C-1001")).toMatchObject({ section: "ended", closeReason: "resolved", caseAction: "new", verified: true });
    expect(ticket("DEMO-104233")).toMatchObject({ status: "resolved", customerId: "cus-nadia" });
    expect(survey("S-2041")).toMatchObject({ status: "sent" });
    expect(texts("C-1001").some((m) => /guarantee/i.test(m.text))).toBe(false);
    expect(db.select().from(schema.interventions).where(and(eq(schema.interventions.chatId, "C-1001"), eq(schema.interventions.kind, "message_block"))).all()).toHaveLength(1);
    expect(texts("C-1001").find((m) => m.tag?.includes("Pulse Check"))?.text).toContain("I’m Chiew");

    // Mei Ling: case reopened, technician booked, survey held
    expect(logs["C-1002"]).toEqual(["Use Suggested Reply", "Send", "Close Chat"]);
    expect(chat("C-1002")).toMatchObject({ section: "ended", closeReason: "pending_technician", caseAction: "reopen" });
    expect(ticket("DEMO-103655").status).toBe("open");
    expect(texts("C-1002").some((m) => m.text.includes("booked a technician"))).toBe(true);
    expect(survey("S-2044")).toMatchObject({ status: "held" });

    // Jason: two warnings, supervisor alert, polite closure, incident, case stays open
    expect(logs["C-1003"]).toEqual(["Send"]);
    expect(chat("C-1003")).toMatchObject({ section: "ended", closeReason: "abuse_policy", caseAction: "follow_up" });
    expect(db.select().from(schema.incidents).where(eq(schema.incidents.chatId, "C-1003")).get()).toMatchObject({ supervisorAlerted: true });
    expect(db.select().from(schema.interventions).where(eq(schema.interventions.chatId, "C-1003")).all().map((r) => `${r.kind}${r.number ?? ""}`)).toEqual(["abuse_warning1", "abuse_warning2", "policy_close"]);
    expect(ticket("DEMO-103402").status).toBe("open");
    expect(survey("S-2045")).toMatchObject({ status: "held" });
    expect(events).toContain("airis.supervisor_alerted");

    // Priya: queued while the slots were full, assigned after a close, then closed with her own survey
    expect(logs["C-1004"]).toEqual(["Use Suggested Reply", "Close Chat"]);
    expect(chat("C-1004")).toMatchObject({ agentId: "chiew", section: "ended", closeReason: "resolved", caseAction: "new" });
    expect(texts("C-1004").find((m) => m.sender === "airis")?.text).toContain("Thanks for waiting");
    expect(ticket("DEMO-104240").status).toBe("resolved");

    // Priya wrote on Live Chat; the other three on WhatsApp. Live Chat records no WhatsApp cost rows.
    expect(["C-1001", "C-1002", "C-1003", "C-1004"].map((id) => chat(id).channel)).toEqual(["whatsapp", "whatsapp", "whatsapp", "live_chat"]);
    expect(db.select().from(schema.auditEvents).all().filter((a) => a.action === "webhook.message_received" && a.target === "C-1004").every((a) => a.actor === "channel:live_chat")).toBe(true);
    expect(db.select().from(schema.waServiceMessages).all().filter((m) => m.conversationId === "C-1004")).toHaveLength(0);
    expect(db.select().from(schema.waServiceMessages).all().filter((m) => m.conversationId === "C-1001").length).toBeGreaterThan(0);
    // the demo email never arrives on its own
    expect(db.select().from(schema.chats).all().map((c) => c.id).sort()).toEqual(["C-1001", "C-1002", "C-1003", "C-1004"]);

    // the simulator only ever posted customer lines; every audited AI call is the mock (the seeded monthly volume rows are "simulated")
    expect(db.select().from(schema.aiUsage).all().every((u) => u.provider === "mock" || u.provider === "simulated")).toBe(true);
    expect(events.filter((e) => e === "chat.assigned")).toHaveLength(4);
    const first = events.indexOf("chat.closed");
    expect(events.indexOf("chat.assigned", first)).toBeGreaterThan(first);
  }, 20000);

  it("Customer Sends an Email: the simulator writes to Email inbound only when asked, and the email plays to Resolved without a slot", async () => {
    const token = (await (await postJson("/v1/auth/demo", { mode: "simulator" })).json()).token as string;
    await postJson("/v1/agents/chiew/status", { status: "available" });
    const ids = async () => ((await (await call("/v1/chats")).json()).chats as Array<{ id: string }>).map((c) => c.id).sort();
    const started = Date.now();
    while ((await ids()).length < 4 && Date.now() - started < 5000) await sleep(20);
    await sleep(300);
    expect(await ids()).toEqual(["C-1001", "C-1002", "C-1003", "C-1004"]);

    const asked = await fetch(`${base}/v1/simulator/email`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(asked.status).toBe(200);
    while (!(await ids()).includes("C-1005") && Date.now() - started < 8000) await sleep(20);
    await app.ctx.engine.settled();
    const db = app.ctx.db;
    const chat = (id: string) => db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;
    // all three slots are busy and Priya waits, yet the email goes straight to Chiew's Active Chats
    expect(chat("C-1005")).toMatchObject({ channel: "email", agentId: "chiew", section: "active", customerId: "cus-arjun" });
    expect(chat("C-1004").agentId).toBeNull();

    const log: string[] = [];
    await drive("C-1005", "resolved", log);
    await app.ctx.engine.settled();
    expect(log).toEqual(["Use Suggested Reply", "Close Chat"]);
    expect(chat("C-1005")).toMatchObject({ section: "ended", closeReason: "resolved", caseAction: "new" });
    const texts = db.select().from(schema.messages).where(eq(schema.messages.chatId, "C-1005")).all();
    expect(texts.filter((m) => m.sender === "customer").map((m) => m.id)).toEqual(["sim-C-1005-0-0", "sim-C-1005-1-0"]);
    expect(texts.some((m) => m.tag?.includes("Pulse Check"))).toBe(false);
    expect(db.select().from(schema.waServiceMessages).all().filter((m) => m.conversationId === "C-1005")).toHaveLength(0);
    expect(db.select().from(schema.auditEvents).all().filter((a) => a.action === "webhook.message_received" && a.target === "C-1005").map((a) => a.actor)).toEqual(["channel:email", "channel:email"]);
    expect(db.select().from(schema.auditEvents).all().filter((a) => a.action === "simulator.email_requested")).toHaveLength(1);
    // closing the email frees no slot, so Priya still waits
    expect(chat("C-1004").agentId).toBeNull();
  }, 20000);

  it("the simulator is idempotent: a restarted event stream does not repeat customer lines", async () => {
    await postJson("/v1/agents/chiew/status", { status: "available" });
    await sleep(500);
    const ids = db(app).select().from(schema.messages).all().filter((m) => m.sender === "customer").map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((i) => i.startsWith("sim-"))).toBe(true);
    // going offline and available again posts nothing twice
    await postJson("/v1/agents/chiew/status", { status: "offline" });
    await postJson("/v1/agents/chiew/status", { status: "available" });
    await sleep(300);
    const again = db(app).select().from(schema.messages).all().filter((m) => m.sender === "customer").map((m) => m.id);
    expect(new Set(again).size).toBe(again.length);
  });
});

const db = (a: App) => a.ctx.db;
