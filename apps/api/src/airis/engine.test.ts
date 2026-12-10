import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { AirisPanel, ChatActionResponse, ChatDetail, CloseChatResponse, DisplaySettings, Journey, RevealResponse, SendMessageResponse, type Event } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp, PHONES, waPayload, ANONYMOUS } from "../testing.js";
import type { App } from "../app.js";

let app: App;
let events: Event[];
let n = 0;

beforeEach(async () => {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
  events = [];
  app.ctx.bus.subscribe((e) => events.push(e));
});
afterEach(async () => {
  await app.close();
});

const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
/** A reveal needs a signed-in person: Chiew, whose chats these are. */
const reveal = async (id: string, field: string) => app.inject({ method: "POST", url: `/v1/chats/${id}/reveal`, payload: { field }, headers: await bearerFor(app, "chiew") });
const online = () => post("/v1/agents/chiew/status", { status: "available" });
/** The customer says something (what the simulator does), then Airis finishes what it scheduled. */
const say = async (phone: string, text: string) => {
  const r = await post("/v1/channels/whatsapp/webhook", waPayload(phone, text, `t-${++n}`));
  await app.ctx.engine.settled();
  return r;
};
const panel = async (id: string) => AirisPanel.parse((await app.inject(`/v1/chats/${id}/airis`)).json());
const chat = async (id: string) => ChatDetail.parse((await app.inject(`/v1/chats/${id}`)).json());
const send = async (id: string, body: { text: string; useRewrite?: boolean }) => {
  const r = await post(`/v1/chats/${id}/messages`, body);
  await app.ctx.engine.settled();
  return { status: r.statusCode, body: SendMessageResponse.safeParse(r.json()).data };
};
const act = async (id: string, type: "pulse_check" | "verify_identity") => {
  const r = await post(`/v1/chats/${id}/actions`, { type });
  await app.ctx.engine.settled();
  return r;
};
const rows = <T extends keyof typeof schema>(t: T) => app.ctx.db.select().from(schema[t] as never).all() as Array<Record<string, unknown>>;
const audits = (action: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === action);
const agentMessages = (id: string) => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, id), eq(schema.messages.sender, "agent"))).all();

/** Nadia up to the verified state: first message, greeting reply, verify, three tokens. */
async function nadiaVerified() {
  await online();
  await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
  await say(PHONES.nadia, "Yes, I’m here.");
  await act("C-1001", "verify_identity");
  for (const t of ["[answer: date of birth]", "[answer: NRIC last 4]", "[answer: postcode]"]) await say(PHONES.nadia, t);
}

describe("Pulse Check", () => {
  it("greets as Chiew within 2 seconds with no agent action, then waits for the customer", async () => {
    await app.close();
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 800 }); // the shipped default pause
    events = [];
    app.ctx.bus.subscribe((e) => events.push(e));
    await online();
    const started = Date.now();
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", "p-1"));
    let greeting;
    while (!(greeting = (await chat("C-1001")).messages.find((m) => m.sender === "airis")) && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 25));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(greeting).toMatchObject({ text: expect.stringContaining("I’m Chiew from Kirana Mobile"), tag: "Airis to Customer · Pulse Check Greeting, Sent for Chiew" });
    expect(events.map((e) => e.type)).toContain("airis.pulse_sent");
    expect(agentMessages("C-1001")).toHaveLength(0);
    const c = await chat("C-1001");
    expect(c.section).toBe("pulse"); // waiting on the customer
    expect((await panel("C-1001")).step).toBe(1);
  });

  it("moves to active once the customer replies, and offers Verify Identity", async () => {
    await online();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    expect((await panel("C-1001")).nextAgentAction).toBeNull(); // still waiting for the customer
    await say(PHONES.nadia, "Yes, I’m here.");
    const p = await panel("C-1001");
    expect((await chat("C-1001")).section).toBe("active");
    expect(p).toMatchObject({ step: 1, nextAgentAction: "Verify Identity", task: { title: "Verify Identity", detail: "Needed for: roaming activation" }, emotion: "Neutral" });
    expect(p.handover).toMatchObject({ intent: "roaming_activation" });
  });

  it("keeps a queued chat warm with no agent until a slot frees", async () => {
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason, PHONES.priya]) await say(p, "Hello");
    const c = await chat("C-1001");
    expect(c).toMatchObject({ queued: true, agentId: null, section: "warm" });
    expect(c.messages.map((m) => m.sender)).toEqual(["customer"]); // no greeting without an agent
    await online();
    await app.ctx.engine.settled();
    expect((await chat("C-1001")).messages.some((m) => m.sender === "airis")).toBe(true);
  });
});

describe("identity verification and reveal", () => {
  it("verify_identity posts the three questions; three tokens mark 3 of 3 and publish airis.verified", async () => {
    await online();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await say(PHONES.nadia, "Yes, I’m here.");
    const r = await act("C-1001", "verify_identity");
    const body = ChatActionResponse.parse(r.json());
    expect(body.panel).toMatchObject({ step: 2, verification: { required: true, passed: 0, of: 3, verified: false } });
    expect((await chat("C-1001")).messages.at(-1)).toMatchObject({ sender: "airis", tag: "Airis to Customer · Verify Identity, Sent for Chiew" });
    await say(PHONES.nadia, "[answer: date of birth]");
    await say(PHONES.nadia, "[answer: NRIC last 4]");
    expect((await panel("C-1001")).verification).toMatchObject({ passed: 2, verified: false });
    expect(events.some((e) => e.type === "airis.verified")).toBe(false);
    await say(PHONES.nadia, "[answer: postcode]");
    const p = await panel("C-1001");
    expect(p.verification).toEqual({ required: true, passed: 3, of: 3, verified: true });
    expect(events.find((e) => e.type === "airis.verified")).toMatchObject({ passed: 3, of: 3 });
    expect(p).toMatchObject({ nextAgentAction: "Use Suggested Reply", suggestedReply: "Thanks, Nadia, you’re verified. I can add Asia Roam for your Tokyo trip.", task: { detail: "Verified · 3 of 3 checks" } });
    expect((await chat("C-1001")).verified).toBe(true);
    // asking again changes nothing
    await act("C-1001", "verify_identity");
    expect((await chat("C-1001")).messages.filter((m) => m.tag?.includes("Verify Identity"))).toHaveLength(1);
  });

  it("reveal: 403 before verification, value after, a second reveal ends the first, two audit rows, no value in them", async () => {
    await online();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    const denied = await reveal("C-1001", "nric");
    expect(denied.statusCode).toBe(403);
    expect(audits("chat.field_revealed")).toHaveLength(0);
    expect(audits("chat.reveal_denied")).toHaveLength(1);

    await say(PHONES.nadia, "Yes, I’m here.");
    await act("C-1001", "verify_identity");
    for (const t of ["[answer: date of birth]", "[answer: NRIC last 4]", "[answer: postcode]"]) await say(PHONES.nadia, t);

    const first = RevealResponse.parse((await reveal("C-1001", "nric")).json());
    expect(first).toMatchObject({ field: "nric", value: "900314-18-5126", ttlSeconds: 3 });
    const second = RevealResponse.parse((await reveal("C-1001", "phone")).json());
    expect(second.value).toBe("+60 12-000 0123");
    const done = audits("chat.field_revealed");
    expect(done).toHaveLength(2);
    expect(JSON.parse(done[0].payload!)).toMatchObject({ field: "nric", endedPrevious: null });
    expect(JSON.parse(done[1].payload!)).toMatchObject({ field: "phone", endedPrevious: "nric" });
    expect(first.auditId).toBe(done[0].id);
    for (const a of done) expect(a.payload).not.toMatch(/900314|5126|0123/);
    expect((await reveal("C-1001", "email")).statusCode).toBe(400);
  });

  it("customers whose request needs no identity check still get 403 for name, nric and phone until verified", async () => {
    await online();
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    await say(PHONES.jason, "Still waiting for the new SIM. It’s been 5 days. This is ridiculous.");
    for (const id of ["C-1002", "C-1003"]) {
      for (const field of ["name", "nric", "phone"]) expect((await reveal(id, field)).statusCode).toBe(403);
    }
    expect(audits("chat.reveal_denied")).toHaveLength(6);
    expect(audits("chat.field_revealed")).toHaveLength(0);
    for (const a of audits("chat.reveal_denied")) expect(a.payload).toMatch(/verify_identity_required/);
  });
});

describe("message check", () => {
  it("blocks Nadia's unconfirmed promise: never reaches the customer; block, rewrite and intervention recorded", async () => {
    await nadiaVerified();
    const ok = await send("C-1001", { text: "Thanks, Nadia, you’re verified. I can add Asia Roam for your Tokyo trip." });
    expect(ok.body?.check.result).toBe("passed");
    await say(PHONES.nadia, "How much is it? I don’t want a huge bill.");
    const p3 = await panel("C-1001");
    expect(p3).toMatchObject({ step: 3, nextAgentAction: "Send", agentDraft: "I guarantee you won’t pay anything extra.", emotion: "Concerned" });

    events.length = 0;
    const sentBefore = agentMessages("C-1001").length;
    const blocked = await send("C-1001", { text: "I guarantee you won't pay anything extra" });
    expect(blocked.body).toMatchObject({ message: null, check: { result: "blocked", reason: "unconfirmed_promise", rewrite: expect.stringContaining("RM 38") } });
    expect(agentMessages("C-1001")).toHaveLength(sentBefore);
    expect(events.some((e) => e.type === "message.received" && e.from === "agent")).toBe(false);
    expect(events.find((e) => e.type === "airis.check")).toMatchObject({ check: { result: "blocked" } });
    expect((await chat("C-1001")).messages.some((m) => /guarantee/i.test(m.text))).toBe(false);
    const iv = rows("interventions").filter((r) => r.kind === "message_block");
    expect(iv).toHaveLength(1);
    expect(iv[0]).toMatchObject({ chatId: "C-1001", original: "I guarantee you won't pay anything extra" });
    expect(audits("chat.message_blocked")).toHaveLength(1);

    const p4 = await panel("C-1001");
    expect(p4).toMatchObject({ step: 4, nextAgentAction: "Use Rewrite", agentDraft: expect.stringContaining("RM 38"), block: { original: "I guarantee you won't pay anything extra", reason: "unconfirmed_promise" } });

    const used = await send("C-1001", { text: "I guarantee you won’t pay anything extra.", useRewrite: true });
    expect(used.body?.check.result).toBe("passed");
    expect(used.body?.message).toMatchObject({ text: p4.block!.rewrite, tag: "Articulator AI · Passed by Airis" });
    const p5 = await panel("C-1001");
    expect(p5).toMatchObject({ step: 5, block: null });
    await say(PHONES.nadia, "Great, that’s clear. Please go ahead!");
    expect(await panel("C-1001")).toMatchObject({ nextAgentAction: "Close Chat", emotion: "Pleased", scenario: { name: "Roaming activation", confidence: 0.91 }, task: { title: "Schedule Asia Roam 7D" } });
  });

  it("blocks a promise anywhere in the chat, not only at the scripted step", async () => {
    await online();
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    const r = await send("C-1002", { text: "I promise the technician will fix it 100%" });
    expect(r.body?.check).toMatchObject({ result: "blocked", reason: "unconfirmed_promise" });
    expect(r.body?.message).toBeNull();
    expect((await panel("C-1002")).step).toBe(1); // still at the greeting: a blocked draft does not move the script
  });
});

describe("abuse policy", () => {
  /** Jason through step 3: greeting reply abusive, warning 1, a civil reply, the agent sends the courier update. */
  async function jasonToStep3() {
    await online();
    await say(PHONES.jason, "Still waiting for the new SIM. It’s been 5 days. This is ridiculous.");
    await say(PHONES.jason, "Yes. You people are useless. [abusive language removed]");
    await say(PHONES.jason, "Fine. So where is my SIM?");
    const p = await panel("C-1003");
    expect(p).toMatchObject({ step: 2, nextAgentAction: "Send" });
    await send("C-1003", { text: p.agentDraft! });
  }

  it("warning 1, warning 2 with supervisor alert and support card, then polite closure with an incident", async () => {
    await online();
    await say(PHONES.jason, "Still waiting for the new SIM. It’s been 5 days. This is ridiculous.");
    expect(events.some((e) => e.type === "airis.abuse_warning")).toBe(false); // "ridiculous" alone is not abuse
    await say(PHONES.jason, "Yes. You people are useless. [abusive language removed]");

    expect(events.filter((e) => e.type === "airis.abuse_warning")).toEqual([{ type: "airis.abuse_warning", chatId: "C-1003", number: 1 }]);
    let c = await chat("C-1003");
    expect(c.messages.at(-1)).toMatchObject({ sender: "airis", tag: "Airis to Customer · Respectful Warning 1 of 2" });
    expect(c.emotion).toBe("Angry");
    expect(await panel("C-1003")).toMatchObject({ step: 2, abuse: { title: "Abusive Language Detected", warnings: 1, incidentId: null }, support: null });

    await say(PHONES.jason, "Fine. So where is my SIM?");
    expect((await panel("C-1003")).abuse).toMatchObject({ title: "Warning 1 of 2 Sent", status: "Customer continued without abuse" });
    expect((await panel("C-1003")).nextAgentAction).toBe("Send");
    expect((await chat("C-1003")).emotion).toBe("Concerned");
    await send("C-1003", { text: "Your SIM was dispatched on 3 Dec and is with the courier. I’m sending you the tracking link now." });

    events.length = 0;
    await say(PHONES.jason, "Not good enough. [abusive language removed] You are all idiots.");
    expect(events.filter((e) => e.type === "airis.abuse_warning")).toEqual([{ type: "airis.abuse_warning", chatId: "C-1003", number: 2 }]);
    expect(events.some((e) => e.type === "airis.supervisor_alerted")).toBe(true);
    const p2 = await panel("C-1003");
    expect(p2).toMatchObject({ step: 4, abuse: { title: "Abuse Continued", warnings: 2 }, support: expect.stringContaining("supervisor has been alerted") });
    expect((await chat("C-1003")).messages.at(-1)?.tag).toBe("Airis to Customer · Respectful Warning 2 of 2");
    expect(rows("incidents")).toHaveLength(0);
    expect(audits("airis.supervisor_alerted")).toHaveLength(1);

    events.length = 0;
    await say(PHONES.jason, "[abusive language removed]");
    c = await chat("C-1003");
    expect(c.section).toBe("ended");
    expect(c.messages.at(-1)).toMatchObject({ sender: "airis", tag: "Airis to Customer · Polite Closure Under Policy" });
    const incidents = rows("incidents");
    expect(incidents).toEqual([expect.objectContaining({ id: "INC-2026-0412", chatId: "C-1003", supervisorAlerted: true, evidenceRef: "transcript:C-1003" })]);
    expect(events.find((e) => e.type === "chat.closed")).toMatchObject({ reason: "abuse_policy", incidentId: "INC-2026-0412" });
    const kinds = rows("interventions").map((r) => `${r.kind}${r.number ?? ""}`);
    expect(kinds).toEqual(["abuse_warning1", "abuse_warning2", "policy_close"]);
    const end = await panel("C-1003");
    expect(end).toMatchObject({ closed: { label: "Chat Closed by Airis · Abuse Policy", reason: "abuse_policy", caseAction: "follow_up", ticketId: "DEMO-103402", incidentId: "INC-2026-0412" }, surveyOnClose: { status: "Not Sent" }, nextAgentAction: null });
    expect(end.ticketDraft).toContain("DEMO-103402");
    // the case stays open and the survey is held
    expect(app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, "DEMO-103402")).get()?.status).toBe("open");
    expect(app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.ticketId, "DEMO-103402")).get()).toMatchObject({ status: "held" });
  });

  it("the agent can trigger a warning by hand: same effects, audited, in order", async () => {
    await jasonToStep3();
    // warning 1 was already sent by Airis
    expect((await post("/v1/chats/C-1003/interventions", { type: "abuse_warning", number: 1 })).statusCode).toBe(409);
    events.length = 0;
    const r = await post("/v1/chats/C-1003/interventions", { type: "abuse_warning", number: 2 });
    expect(r.statusCode).toBe(200);
    expect(ChatActionResponse.parse(r.json()).panel.abuse).toMatchObject({ warnings: 2 });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["message.received", "airis.abuse_warning", "airis.supervisor_alerted"]));
    const a = audits("airis.abuse_warning").filter((x) => JSON.parse(x.payload!).trigger === "agent");
    expect(a).toHaveLength(1);
    expect(a[0].actor).toBe("chiew");
    expect((await post("/v1/chats/C-1003/interventions", { type: "abuse_warning", number: 3 })).statusCode).toBe(400);
  });

  it("a manual warning 2 before warning 1 is refused", async () => {
    await online();
    await say(PHONES.jason, "Still waiting for the new SIM. It’s been 5 days. This is ridiculous.");
    expect((await post("/v1/chats/C-1003/interventions", { type: "abuse_warning", number: 2 })).statusCode).toBe(409);
    expect((await post("/v1/chats/C-1003/interventions", { type: "abuse_warning", number: 1 })).statusCode).toBe(200);
  });
});

describe("case check and close", () => {
  it("case check verdicts: Nadia new, Mei Ling reopen, Jason follow-up, each with reasons and confidence", async () => {
    await online();
    for (const [p, first] of [[PHONES.nadia, "Hello"], [PHONES.meiLing, "Hello"], [PHONES.jason, "Hello"]] as const) await say(p, first);
    const verdicts = [];
    for (const id of ["cus-nadia", "cus-mei", "cus-jason"]) verdicts.push(Journey.parse((await app.inject(`/v1/customers/${id}/journey`)).json()).caseCheck!);
    expect(verdicts.map((v) => [v.action, v.confidence, v.linkedTicket])).toEqual([["new", 0.94, "DEMO-103871"], ["reopen", 0.96, "DEMO-103655"], ["follow_up", 0.97, "DEMO-103402"]]);
    for (const v of verdicts) expect(v.reasons.length).toBeGreaterThanOrEqual(2);
    // the provider ran the case check when each chat was assigned, and the event carried it
    const updates = events.filter((e) => e.type === "airis.updated" && e.caseCheck);
    expect(updates.map((e) => e.type === "airis.updated" && e.caseCheck?.action)).toEqual(["new", "reopen", "follow_up"]);
    expect(rows("aiUsage").filter((u) => u.task === "case_check")).toHaveLength(3);
  });

  it("closing Nadia as resolved creates DEMO-104233 linked to DEMO-103871 and sends the survey", async () => {
    await nadiaVerified();
    await send("C-1001", { text: "Thanks, Nadia, you’re verified. I can add Asia Roam for your Tokyo trip." });
    await say(PHONES.nadia, "How much is it? I don’t want a huge bill.");
    await send("C-1001", { text: "I guarantee you won’t pay anything extra." });
    await send("C-1001", { text: "x", useRewrite: true });
    await say(PHONES.nadia, "Great, that’s clear. Please go ahead!");

    events.length = 0;
    const r = await post("/v1/chats/C-1001/close", { reason: "resolved" });
    expect(r.statusCode).toBe(200);
    const body = CloseChatResponse.parse(r.json());
    expect(body).toMatchObject({ caseAction: "new", ticketId: "DEMO-104233", linkedTicket: "DEMO-103871", incidentId: null, survey: { status: "sent", surveyId: "S-2041", reason: null } });
    expect(app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, "DEMO-104233")).get()).toMatchObject({ status: "resolved", category: "Roaming › Activation", customerId: "cus-nadia" });
    expect(app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.id, "S-2041")).get()).toMatchObject({ status: "sent", ticketId: "DEMO-104233" });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["chat.closed", "survey.sent"]));
    const c = await chat("C-1001");
    expect(c.section).toBe("ended");
    const row = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1001")).get()!;
    expect(row).toMatchObject({ closeReason: "resolved", caseAction: "new" });
    expect(await panel("C-1001")).toMatchObject({ closed: { label: "Chat Closed · Resolved", ticketId: "DEMO-104233", linkedTicket: "DEMO-103871" }, surveyOnClose: { status: "Sent by Email" } });
    expect(audits("chat.closed")).toHaveLength(1);
    expect((await post("/v1/chats/C-1001/close", { reason: "resolved" })).statusCode).toBe(409);
    expect((await post("/v1/chats/C-1001/messages", { text: "hi" })).statusCode).toBe(409);
  });

  it("closing Mei Ling for a technician reopens DEMO-103655 and holds the survey with a reason", async () => {
    await online();
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    await say(PHONES.meiLing, "Yes, still here.");
    expect(await panel("C-1002")).toMatchObject({ nextAgentAction: "Use Suggested Reply", task: { title: "Run Line Check" } });
    const body = CloseChatResponse.parse((await post("/v1/chats/C-1002/close", { reason: "pending_technician" })).json());
    expect(body).toMatchObject({ caseAction: "reopen", ticketId: "DEMO-103655", linkedTicket: null, survey: { status: "held", surveyId: "S-2044", reason: expect.stringContaining("technician") } });
    const t = app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, "DEMO-103655")).get();
    expect(t).toMatchObject({ status: "open", closedAt: null });
    expect(app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.id, "S-2044")).get()).toMatchObject({ status: "held", heldReason: expect.any(String) });
    expect(events.some((e) => e.type === "survey.sent")).toBe(false);
  });

  it("validates the reason and 404s for an unknown chat", async () => {
    expect((await post("/v1/chats/C-1001/close", { reason: "banana" })).statusCode).toBe(400);
    expect((await post("/v1/chats/C-9999/close", { reason: "resolved" })).statusCode).toBe(404);
    await say(PHONES.nadia, "Hello"); // queued: nobody is available
    expect((await post("/v1/chats/C-1001/close", { reason: "resolved" })).statusCode).toBe(409);
  });
});

describe("concurrency", () => {
  it("four customers arrive: 3 slots, Priya waits, then is assigned and greeted when a chat closes", async () => {
    await online();
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason, PHONES.priya]) await say(p, "Hello");
    const list = (await app.inject("/v1/chats?agent=chiew")).json().chats as Array<{ id: string }>;
    expect(list.map((c) => c.id).sort()).toEqual(["C-1001", "C-1002", "C-1003"]);
    expect(await chat("C-1004")).toMatchObject({ queued: true, section: "warm" });
    expect(events.filter((e) => e.type === "chat.assigned")).toHaveLength(3);

    events.length = 0;
    const body = CloseChatResponse.parse((await post("/v1/chats/C-1002/close", { reason: "pending_technician" })).json());
    expect(body.assignedChatIds).toEqual(["C-1004"]);
    await app.ctx.engine.settled();
    expect(events.find((e) => e.type === "chat.assigned")).toMatchObject({ chatId: "C-1004", agentId: "chiew" });
    const priya = await chat("C-1004");
    expect(priya).toMatchObject({ queued: false, agentId: "chiew" });
    expect(priya.messages.find((m) => m.sender === "airis")?.text).toContain("Thanks for waiting");
    expect((await panel("C-1004")).handover).toMatchObject({ intent: "plan_information" });
  });
});

describe("settings", () => {
  it("GET returns blinkEnabled true; PUT needs settings.manage and is audited as the signed-in Team Lead", async () => {
    expect(DisplaySettings.parse((await app.inject("/v1/settings")).json())).toEqual({ blinkEnabled: true, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: false });
    expect((await app.inject({ method: "PUT", url: "/v1/settings", payload: { blinkEnabled: false }, headers: ANONYMOUS })).statusCode).toBe(401);
    const chiew = await bearerFor(app, "chiew");
    expect((await app.inject({ method: "PUT", url: "/v1/settings", payload: { blinkEnabled: false }, headers: chiew })).statusCode).toBe(403);
    expect(audits("settings.updated")).toHaveLength(0);
    const rina = await bearerFor(app);
    let r = await app.inject({ method: "PUT", url: "/v1/settings", payload: { blinkEnabled: false }, headers: rina });
    expect(DisplaySettings.parse(r.json())).toEqual({ blinkEnabled: false, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: false });
    expect(DisplaySettings.parse((await app.inject("/v1/settings")).json()).blinkEnabled).toBe(false);
    expect(audits("settings.updated")[0]).toMatchObject({ actor: "rina" });
    r = await app.inject({ method: "PUT", url: "/v1/settings", payload: { blinkEnabled: true }, headers: rina });
    expect(r.statusCode).toBe(200);
    expect(audits("settings.updated")[1]).toMatchObject({ actor: "rina" });
    expect(JSON.parse(audits("settings.updated")[1].payload!)).toEqual({ area: "display", before: { blinkEnabled: false }, after: { blinkEnabled: true } });
    expect((await app.inject({ method: "PUT", url: "/v1/settings", payload: { blinkEnabled: "yes" }, headers: rina })).statusCode).toBe(400);
  });
});

describe("AI metering in the step engine", () => {
  it("every Airis judgement wrote an ai_usage row and an ai.call audit row", async () => {
    const seeded = rows("aiUsage").length; // historical rows from the seed
    await nadiaVerified();
    const usage = rows("aiUsage").slice(seeded);
    const calls = audits("ai.call");
    expect(usage.length).toBeGreaterThan(8);
    expect(calls).toHaveLength(usage.length);
    expect(new Set(usage.map((u) => u.task))).toEqual(new Set(["handover_summary", "case_check", "emotion", "abuse_detect", "suggest_reply"]));
    for (const u of usage) expect(u).toMatchObject({ provider: "mock", model: "mock-airis-1" });
    for (const a of calls) expect(a.payload).not.toMatch(/900314|5126|answer:/);
  });
});
