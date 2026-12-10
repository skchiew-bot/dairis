import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentStatusResponse, ApiError, ChatDetail, ChatList, Health, Journey, Meta, SendMessageResponse, Session, WebhookResponse } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { makeTestApp, PHONES, waPayload } from "./testing.js";
import { redact } from "./audit/index.js";
import { EventBus } from "./events/bus.js";
import { chooseAgent, freeSlots } from "./chats/assign.js";
import type { App } from "./app.js";

let app: App;
beforeEach(async () => {
  app = await makeTestApp();
});
afterEach(async () => {
  await app.close();
});

const audits = () => app.ctx.db.select().from(schema.auditEvents).all();
const auditCount = (action: string) => audits().filter((a) => a.action === action).length;
const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
const setStatus = (status: "available" | "offline") => post("/v1/agents/chiew/status", { status });

describe("health and meta", () => {
  it("serves /health and /v1/meta", async () => {
    expect(Health.parse((await app.inject("/health")).json()).ok).toBe(true);
    const meta = Meta.parse((await app.inject("/v1/meta")).json());
    expect(meta.liveProductionEnabled).toBe(false);
  });
  it("returns 404 json for unknown routes", async () => {
    const r = await app.inject("/nope");
    expect(r.statusCode).toBe(404);
    ApiError.parse(r.json());
  });
});

describe("POST /v1/auth/demo", () => {
  it("signs in the simulator as chiew and audits it", async () => {
    const r = await post("/v1/auth/demo", { mode: "simulator" });
    expect(r.statusCode).toBe(200);
    const s = Session.parse(r.json());
    expect(s.agentId).toBe("chiew");
    expect(r.headers["set-cookie"]).toContain("airis_session=");
    expect(auditCount("auth.demo_signed_in")).toBe(1);
  });
  it("returns 403 for production and audits it", async () => {
    const r = await post("/v1/auth/demo", { mode: "production" });
    expect(r.statusCode).toBe(403);
    ApiError.parse(r.json());
    expect(auditCount("auth.demo_denied")).toBe(1);
  });
  it("keeps returning 403 for production even when the flag is true: Live has its own sign-in", async () => {
    await app.close();
    app = await makeTestApp({ LIVE_PRODUCTION_ENABLED: "true" });
    const r = await post("/v1/auth/demo", { mode: "production" });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Use the Live sign-in.");
  });
  it("rejects a bad body with a readable 400", async () => {
    const r = await post("/v1/auth/demo", { mode: "banana" });
    expect(r.statusCode).toBe(400);
    expect(ApiError.parse(r.json()).error).toContain("body.mode");
  });
});

describe("POST /v1/agents/:id/status", () => {
  it("updates the agent, publishes the event and audits", async () => {
    const seen: string[] = [];
    app.ctx.bus.subscribe((e) => seen.push(e.type));
    const r = await setStatus("available");
    expect(r.statusCode).toBe(200);
    expect(AgentStatusResponse.parse(r.json()).status).toBe("available");
    expect(seen).toEqual(["agent.status_changed"]);
    expect(app.ctx.db.select().from(schema.agents).get()?.status).toBe("available");
    expect(auditCount("agent.status_changed")).toBe(1);
  });
  it("404s for an unknown agent and 400s for a bad status", async () => {
    expect((await post("/v1/agents/nobody/status", { status: "available" })).statusCode).toBe(404);
    expect((await post("/v1/agents/chiew/status", { status: "busy" })).statusCode).toBe(400);
  });
  it("assigns waiting chats up to max_slots when going available", async () => {
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason, PHONES.farid]) await post("/v1/channels/whatsapp/webhook", waPayload(p, "Hello"));
    const r = AgentStatusResponse.parse((await setStatus("available")).json());
    expect(r.assignedChatIds).toEqual(["C-1001", "C-1002", "C-1003"]);
    const list = ChatList.parse((await app.inject("/v1/chats")).json());
    expect(list.chats.filter((c) => c.queued)).toHaveLength(1);
  });
});

describe("POST /v1/channels/whatsapp/webhook", () => {
  it("creates Nadia's chat C-1001, stores the message, assigns and audits", async () => {
    await setStatus("available");
    const seen: string[] = [];
    app.ctx.bus.subscribe((e) => seen.push(e.type));
    const r = await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?"));
    expect(r.statusCode).toBe(200);
    const body = WebhookResponse.parse(r.json());
    expect(body.results[0]).toMatchObject({ chatId: "C-1001", assignedTo: "chiew", duplicate: false });
    // Airis also publishes airis.updated (emotion, case check) once it has read the chat.
    expect(seen.filter((t) => t !== "airis.updated")).toEqual(["message.received", "chat.assigned"]);
    const chat = ChatDetail.parse((await app.inject("/v1/chats/C-1001")).json());
    expect(chat.section).toBe("pulse");
    expect(chat.messages).toHaveLength(1);
    expect(chat.emotion).toBe("Neutral");
    const a = audits().find((x) => x.action === "webhook.message_received")!;
    expect(a.target).toBe("C-1001");
    expect(a.payload).not.toContain("0123,");
    expect(a.payload).not.toMatch(/60120000123|000 0123|Nadia Aziz/);
  });
  it("appends to the open chat and ignores a repeated message id", async () => {
    await setStatus("available");
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "one", "m1"));
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "two", "m2"));
    const dup = WebhookResponse.parse((await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "two", "m2"))).json());
    expect(dup.accepted).toBe(0);
    expect(ChatDetail.parse((await app.inject("/v1/chats/C-1001")).json()).messages).toHaveLength(2);
    expect(auditCount("webhook.message_received")).toBe(2);
  });
  it("queues the chat when no agent is available", async () => {
    const r = WebhookResponse.parse((await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hi"))).json());
    expect(r.results[0].assignedTo).toBeNull();
    const chat = ChatDetail.parse((await app.inject("/v1/chats/C-1001")).json());
    expect(chat).toMatchObject({ queued: true, agentId: null, unread: 1 });
  });
  it("3 slots: the fourth customer waits", async () => {
    await setStatus("available");
    const out = [];
    // The fourth scripted customer is Priya (C-1004): she arrives while all three slots are busy.
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason, PHONES.priya]) out.push(WebhookResponse.parse((await post("/v1/channels/whatsapp/webhook", waPayload(p, "Hello"))).json()).results[0]);
    expect(out.map((o) => o.assignedTo)).toEqual(["chiew", "chiew", "chiew", null]);
    expect(out[3].chatId).toBe("C-1004");
    const queued = ChatList.parse((await app.inject("/v1/chats")).json()).chats.find((c) => c.id === "C-1004")!;
    expect(queued).toMatchObject({ queued: true, agentId: null, section: "warm" });
    const mine = ChatList.parse((await app.inject("/v1/chats?agent=chiew")).json());
    expect(mine.chats).toHaveLength(3);
  });
  it("a customer with no script gets the next free chat id and still queues", async () => {
    await setStatus("available");
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason]) await post("/v1/channels/whatsapp/webhook", waPayload(p, "Hello"));
    const r = WebhookResponse.parse((await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.farid, "Hello"))).json()).results[0];
    expect(r.assignedTo).toBeNull();
    expect(r.chatId).toBe("C-1004");
  });
  it("404s for an unknown number and 400s for a bad body", async () => {
    expect((await post("/v1/channels/whatsapp/webhook", waPayload("60190009999", "Hi"))).statusCode).toBe(404);
    expect((await post("/v1/channels/whatsapp/webhook", { entry: "x" })).statusCode).toBe(400);
  });
});

describe("chats and journey", () => {
  beforeEach(async () => {
    await setStatus("available");
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.meiLing, "My wifi keeps dropping"));
  });
  it("lists masked inbox rows", async () => {
    const r = await app.inject("/v1/chats?agent=chiew");
    const list = ChatList.parse(r.json());
    expect(list.chats[0]).toMatchObject({ id: "C-1002", section: "pulse", lastMessage: { sender: "customer" } });
    const full = app.ctx.db.select().from(schema.customers).all().find((c) => c.id === "cus-mei")!;
    for (const v of [full.nameFull, full.nricFull, full.phoneFull]) expect(r.body).not.toContain(v);
  });
  it("returns one chat and 404s for an unknown one", async () => {
    const r = await app.inject("/v1/chats/C-1002");
    ChatDetail.parse(r.json());
    expect(r.body).not.toMatch(/nricFull|phoneFull|nameFull|\d{6}-\d{2}-\d{4}/);
    expect((await app.inject("/v1/chats/C-9999")).statusCode).toBe(404);
  });
  it("returns the journey with the case check from the scenario", async () => {
    const j = Journey.parse((await app.inject("/v1/customers/cus-mei/journey")).json());
    expect(j.caseCheck).toMatchObject({ action: "reopen", confidence: 0.96, verdict: "Reopened Case" });
    expect(j.caseCheck?.reasons.length).toBeGreaterThanOrEqual(2);
    expect(j.contacts.length).toBeGreaterThan(0);
    expect(j.today?.chatId).toBe("C-1002");
  });
  it("lists journey contacts oldest first, so Today comes last", async () => {
    const j = Journey.parse((await app.inject("/v1/customers/cus-nadia/journey")).json());
    expect(j.contacts.length).toBeGreaterThan(1);
    const starts = j.contacts.map((c) => c.date);
    expect(starts).toEqual([...starts].sort());
  });
  it("journey without a scenario has a null case check; unknown id 404s", async () => {
    const j = Journey.parse((await app.inject("/v1/customers/cus-farid/journey")).json());
    expect(j.caseCheck).toBeNull();
    expect((await app.inject("/v1/customers/nobody/journey")).statusCode).toBe(404);
  });
});

describe("POST /v1/chats/:id/messages", () => {
  it("stores the reply, publishes events and audits", async () => {
    await setStatus("available");
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hi"));
    const seen: string[] = [];
    app.ctx.bus.subscribe((e) => seen.push(e.type));
    const r = await post("/v1/chats/C-1001/messages", { text: "Hello Nadia" });
    expect(r.statusCode).toBe(200);
    const body = SendMessageResponse.parse(r.json());
    expect(body.check.result).toBe("passed");
    expect(body.message?.sender).toBe("agent");
    expect(seen).toEqual(["airis.check", "message.received"]);
    expect(ChatDetail.parse((await app.inject("/v1/chats/C-1001")).json()).messages).toHaveLength(2);
    const a = audits().find((x) => x.action === "chat.message_sent")!;
    expect(a.actor).toBe("chiew");
    expect(a.payload).not.toContain("Hello Nadia");
  });
  it("validates, 404s and 409s on a queued chat", async () => {
    expect((await post("/v1/chats/C-1001/messages", { text: "" })).statusCode).toBe(400);
    expect((await post("/v1/chats/C-9999/messages", { text: "x" })).statusCode).toBe(404);
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hi"));
    expect((await post("/v1/chats/C-1001/messages", { text: "x" })).statusCode).toBe(409);
  });
});

describe("helpers", () => {
  it("redacts NRIC and phone values in audit payloads", () => {
    expect(redact("a 900314-18-5126 b +60 12-000 0123 c")).toBe("a [nric] b [phone] c");
    expect(redact('{"phone":"60120000123","alt":"+6012-000 0456"}')).toBe('{"phone":"[phone]","alt":"[phone]"}');
    expect(redact("call 60 12 000 0789 today")).toBe("call [phone] today");
  });
  it("leaves the digits inside ids alone, so a message or correlation id stays traceable", () => {
    for (const id of ["demo-0d1e2a60-1234-5678-9abc-def012345678", "cor-6012-3456-7890-1234-567890123456", "demo-5f2c6041-2345-6789-a601-234567890123"]) {
      expect(redact(JSON.stringify({ messageId: id }))).toBe(JSON.stringify({ messageId: id }));
    }
  });
  it("chooses an available agent with a free slot", () => {
    expect(freeSlots({ id: "a", status: "offline", maxSlots: 3, active: 0 })).toBe(0);
    expect(chooseAgent([{ id: "a", status: "available", maxSlots: 3, active: 3 }])).toBeNull();
    expect(chooseAgent([{ id: "a", status: "available", maxSlots: 3, active: 2 }, { id: "b", status: "available", maxSlots: 3, active: 1 }])).toBe("b");
  });
  it("the bus rejects events that break the contract", () => {
    const bus = new EventBus();
    expect(() => bus.publish({ type: "chat.assigned", chatId: "x" } as never)).toThrow();
  });
});
