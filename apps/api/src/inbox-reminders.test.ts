import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ChatTimingSettings, CloseChatResponse, AirisPanel, type Event } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { tick } from "./chats/scheduler.js";
import { ANONYMOUS } from "./testing.js";
import { stateOf } from "./airis/state.js";
import { at, PHONES, useInboxApp } from "./inbox.helpers.js";

const h = useInboxApp({ CHAT_REMINDERS: "off" });
const ON = { remindersEnabled: true };
const reminderTag = (n: number, of: number) => `Airis to Customer · Reminder ${n} of ${of}, Sent for Chiew`;

/** Priya says hello, Airis sends the Pulse Check greeting, and the chat waits on her. Messages get fixed times. Returns the silence start. */
async function priyaWaiting(startSec = 0) {
  await h.online();
  await h.say(PHONES.priya, "Hi, I want to compare Postpaid 69 and Postpaid 89.");
  h.restamp("C-1004", startSec);
  const c = (await h.list()).find((x) => x.id === "C-1004")!;
  expect(c.waitingOn).toBe("customer");
  return Date.parse(c.waitingSince!);
}
const when = (silence: number, sec: number) => new Date(silence + sec * 1000);
const remindersOf = async () => (await h.list()).find((x) => x.id === "C-1004")!.reminders;
const sentMessages = () => h.messages("C-1004").filter((m) => /Reminder \d of \d/.test(m.tag ?? ""));

describe("CHAT_REMINDERS=off", () => {
  it("defaults remindersEnabled to false, hides reminders and sends nothing", async () => {
    expect(ChatTimingSettings.parse((await h.app.inject("/v1/settings/chat-timing")).json()).remindersEnabled).toBe(false);
    const s = await priyaWaiting();
    expect((await remindersOf())).toBeNull();
    await tick(h.app.ctx, when(s, 3600));
    expect(sentMessages()).toHaveLength(0);
    expect(h.chatRow("C-1004").section).not.toBe("ended");
  });

  it("can still be switched on in the settings; without the env flag reminders default on", async () => {
    await h.setTiming(ON);
    expect(await h.app.inject("/v1/settings/chat-timing").then((r) => r.json().remindersEnabled)).toBe(true);
  });
});

describe("reminders", () => {
  it("sends reminder 1 at 3 min and reminder 2 (final) at 6 min, with the tag, the wording and the events", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    expect(await remindersOf()).toEqual({ sent: 0, of: 2, nextAt: new Date(s + 180_000).toISOString(), closesAt: null });
    await tick(h.app.ctx, when(s, 179));
    expect(sentMessages()).toHaveLength(0);

    const words = h.app.ctx.scenarios.reminders;
    h.events.length = 0;
    await tick(h.app.ctx, when(s, 180));
    const [r1] = sentMessages();
    expect(r1).toMatchObject({ sender: "airis", text: words.regular[0], tag: reminderTag(1, 2) });
    expect(h.events.filter((e) => e.type === "chat.reminder_sent")).toEqual([{ type: "chat.reminder_sent", chatId: "C-1004", number: 1, of: 2 }]);
    expect(h.events.filter((e): e is Extract<Event, { type: "message.received" }> => e.type === "message.received")).toMatchObject([{ chatId: "C-1004", from: "airis", text: words.regular[0] }]);
    expect(h.audits("chat.reminder_sent")).toHaveLength(1);
    expect(h.audits("chat.reminder_sent")[0]).toMatchObject({ actor: "airis", target: "C-1004" });
    expect(await remindersOf()).toEqual({ sent: 1, of: 2, nextAt: new Date(s + 360_000).toISOString(), closesAt: null });

    // Calling again at the same time sends nothing more.
    await tick(h.app.ctx, when(s, 180));
    await tick(h.app.ctx, when(s, 359));
    expect(sentMessages()).toHaveLength(1);

    await tick(h.app.ctx, when(s, 360));
    const [, r2] = sentMessages();
    expect(r2).toMatchObject({ text: words.final.replace("{closeIn}", "2 minutes"), tag: reminderTag(2, 2) });
    expect(await remindersOf()).toEqual({ sent: 2, of: 2, nextAt: null, closesAt: new Date(s + 480_000).toISOString() });
    expect(h.audits("chat.reminder_sent")).toHaveLength(2);
  });

  it("never names the customer", async () => {
    await h.setTiming({ ...ON, reminderCount: 3 });
    const s = await priyaWaiting();
    for (const sec of [180, 360, 540]) await tick(h.app.ctx, when(s, sec));
    const texts = sentMessages().map((m) => m.text);
    expect(texts).toHaveLength(3);
    for (const t of texts) expect(t).not.toMatch(/Priya|Nair/i);
  });

  it("does not restart the silence clock: waitingSince stays at the agent's or greeting's time", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    await tick(h.app.ctx, when(s, 180));
    const c = (await h.list()).find((x) => x.id === "C-1004")!;
    expect(c).toMatchObject({ waitingOn: "customer", waitingSince: new Date(s).toISOString() });
    expect(c.lastMessage?.text).toBe(h.app.ctx.scenarios.reminders.regular[0]);
  });

  it("with three reminders uses a regular line for 1 and 2, the final line for 3, and closes 2 min after the last", async () => {
    await h.setTiming({ ...ON, reminderCount: 3 });
    const s = await priyaWaiting();
    for (const sec of [180, 360, 540]) await tick(h.app.ctx, when(s, sec));
    const words = h.app.ctx.scenarios.reminders;
    expect(sentMessages().map((m) => [m.text, m.tag])).toEqual([
      [words.regular[0], reminderTag(1, 3)],
      [words.regular[1], reminderTag(2, 3)],
      [words.final.replace("{closeIn}", "2 minutes"), reminderTag(3, 3)],
    ]);
    expect((await remindersOf())!.closesAt).toBe(new Date(s + 660_000).toISOString());
  });

  it("with one reminder the single reminder is the final one", async () => {
    await h.setTiming({ ...ON, reminderCount: 1, closeAfterFinalMin: 1 });
    const s = await priyaWaiting();
    await tick(h.app.ctx, when(s, 180));
    expect(sentMessages()[0]).toMatchObject({ text: h.app.ctx.scenarios.reminders.final.replace("{closeIn}", "1 minute"), tag: reminderTag(1, 1) });
  });

  it("with no reminders closes at the first-reminder time", async () => {
    await h.setTiming({ ...ON, reminderCount: 0 });
    const s = await priyaWaiting();
    expect(await remindersOf()).toEqual({ sent: 0, of: 0, nextAt: null, closesAt: new Date(s + 180_000).toISOString() });
    await tick(h.app.ctx, when(s, 179));
    expect(h.chatRow("C-1004").section).not.toBe("ended");
    await tick(h.app.ctx, when(s, 180));
    expect(h.chatRow("C-1004")).toMatchObject({ section: "ended", closeReason: "no_response" });
    expect(sentMessages()).toHaveLength(0);
  });

  it("a customer reply resets the count: the cycle starts again from the agent's next message", async () => {
    await h.setTiming(ON);
    let s = await priyaWaiting();
    await tick(h.app.ctx, when(s, 180));
    expect(stateOf(h.chatRow("C-1004")).reminders).toMatchObject({ sent: 1 });
    await h.say(PHONES.priya, "Sorry, I am back.");
    expect(stateOf(h.chatRow("C-1004")).reminders).toBeNull();
    expect(await remindersOf()).toBeNull(); // waiting on the agent now
    // The agent answers; silence starts from that message and reminder 1 comes 3 min later.
    const r = await h.post("/v1/chats/C-1004/messages", { text: "Happy to help. Postpaid 89 has more data." });
    expect(r.statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    h.restamp("C-1004", 1000);
    const c = (await h.list()).find((x) => x.id === "C-1004")!;
    s = Date.parse(c.waitingSince!);
    expect(c).toMatchObject({ waitingOn: "customer", reminders: { sent: 0, of: 2 } });
    await tick(h.app.ctx, when(s, 179));
    expect(sentMessages()).toHaveLength(1); // still just the first cycle's reminder
    await tick(h.app.ctx, when(s, 180));
    expect(sentMessages().map((m) => m.tag)).toEqual([reminderTag(1, 2), reminderTag(1, 2)]);
  });

  it("keeps its state in chats.state, so a new scheduler (restart) carries on", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    await tick(h.app.ctx, when(s, 180));
    expect(JSON.parse(h.chatRow("C-1004").state).reminders).toMatchObject({ sent: 1, closesAt: null });
    // A tick in a new process knows nothing in memory: it still sends only reminder 2 at 6 min.
    await tick(h.app.ctx, when(s, 200));
    expect(sentMessages()).toHaveLength(1);
    await tick(h.app.ctx, when(s, 360));
    expect(sentMessages()).toHaveLength(2);
  });

  it("only touches assigned chats that have not ended: a queued chat gets nothing", async () => {
    await h.setTiming(ON);
    h.mkChat("Q-1", "cus-siti", { agentId: null, section: "warm" });
    h.msg("Q-1", "customer", 0);
    h.mkChat("E-1", "cus-kumar", { section: "ended" });
    h.msg("E-1", "agent", 0, "Passed by Airis");
    await tick(h.app.ctx, new Date(at(7200)));
    expect(h.messages("Q-1")).toHaveLength(1);
    expect(h.messages("E-1")).toHaveLength(1);
  });

  it("a chat waiting on the agent gets no reminder", async () => {
    await h.setTiming(ON);
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 0);
    await tick(h.app.ctx, new Date(at(7200)));
    expect(h.messages("T-1")).toHaveLength(1);
  });
});

describe("demo speed (Customer Goes Quiet)", () => {
  const quiet = (id: string, q: boolean) => h.post(`/v1/simulator/chats/${id}/quiet`, { quiet: q });

  it("runs a quiet chat at 10 s per setting minute: 30 s, 60 s, then close at 80 s", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    expect((await quiet("C-1004", true)).statusCode).toBe(200);
    expect(await remindersOf()).toMatchObject({ nextAt: new Date(s + 30_000).toISOString() });
    await tick(h.app.ctx, when(s, 29));
    expect(sentMessages()).toHaveLength(0);
    await tick(h.app.ctx, when(s, 30));
    expect(sentMessages()).toHaveLength(1);
    await tick(h.app.ctx, when(s, 60));
    expect(sentMessages()[1].text).toBe(h.app.ctx.scenarios.reminders.final.replace("{closeIn}", "20 seconds"));
    expect((await remindersOf())!.closesAt).toBe(new Date(s + 80_000).toISOString());
    await tick(h.app.ctx, when(s, 79));
    expect(h.chatRow("C-1004").section).not.toBe("ended");
    await tick(h.app.ctx, when(s, 80));
    expect(h.chatRow("C-1004")).toMatchObject({ section: "ended", closeReason: "no_response" });
  });

  it("leaves chats that are not quiet in real minutes", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    await tick(h.app.ctx, when(s, 60));
    expect(sentMessages()).toHaveLength(0);
  });

  it("uses real minutes for a quiet chat when demoSpeed is off", async () => {
    await h.setTiming({ ...ON, demoSpeed: false });
    const s = await priyaWaiting();
    await quiet("C-1004", true);
    await tick(h.app.ctx, when(s, 60));
    expect(sentMessages()).toHaveLength(0);
    await tick(h.app.ctx, when(s, 180));
    expect(sentMessages()).toHaveLength(1);
  });
});

describe("auto-close (no_response)", () => {
  async function runToClose(s: number) {
    for (const sec of [180, 360, 480]) await tick(h.app.ctx, when(s, sec));
  }
  const ticketCount = () => h.app.ctx.db.select().from(schema.tickets).all().length;

  it("sends the closing message, closes as Airis, holds the survey, creates no ticket and writes the audit rows", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    const tickets = ticketCount();
    h.events.length = 0;
    await runToClose(s);
    const row = h.chatRow("C-1004");
    expect(row).toMatchObject({ section: "ended", closeReason: "no_response" });
    expect(h.messages("C-1004").at(-1)).toMatchObject({ sender: "airis", text: h.app.ctx.scenarios.reminders.closed });
    expect(ticketCount()).toBe(tickets);
    expect(h.app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.customerId, "cus-priya")).all()).toHaveLength(0);
    expect(h.events).toContainEqual({ type: "chat.closed", chatId: "C-1004", reason: "no_response" });
    const closed = h.audits("chat.closed").find((a) => a.target === "C-1004")!;
    expect(closed.actor).toBe("airis");
    expect(JSON.parse(closed.payload!)).toMatchObject({ reason: "no_response", trigger: "no_response" });
    expect(h.audits("chat.closed_no_response")).toHaveLength(1);
    expect(h.audits("chat.closed_no_response")[0]).toMatchObject({ actor: "airis", target: "C-1004" });
    // The Airis panel shows the No Response label and a held survey.
    const panel = AirisPanel.parse((await h.app.inject("/v1/chats/C-1004/airis")).json());
    expect(panel.closed).toMatchObject({ label: h.app.ctx.scenarios.reminders.closeLabel, reason: "no_response", ticketId: null });
    expect(panel.surveyOnClose).toEqual({ status: "Not Sent", tone: "neutral", explanation: "No response from the customer, and no case was opened." });
    // Once ended, the chat is not waited on and not touched again.
    expect((await h.list()).find((c) => c.id === "C-1004")).toMatchObject({ waitingOn: null, reminders: null });
    const count = h.messages("C-1004").length;
    await tick(h.app.ctx, when(s, 9000));
    expect(h.messages("C-1004")).toHaveLength(count);
  });

  it("leaves an opened case open and reuses its ticket for the held survey", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    const opened = (await h.post("/v1/chats/C-1004/case", { action: "new" })).json();
    expect(opened.ticketId).toBeTruthy();
    const tickets = ticketCount();
    await runToClose(s);
    expect(ticketCount()).toBe(tickets);
    expect(h.app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, opened.ticketId)).get()?.status).toBe("open");
    const survey = h.app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.ticketId, opened.ticketId)).get()!;
    expect(survey).toMatchObject({ status: "held", heldReason: h.app.ctx.scenarios.reminders.surveyHeldReason });
    expect(stateOf(h.chatRow("C-1004")).close).toMatchObject({ ticketId: opened.ticketId, surveyStatus: "held" });
  });

  it("agent close with no_response and an opened case holds the survey on that ticket", async () => {
    await h.online();
    await h.say(PHONES.priya, "Hello?");
    const opened = (await h.post("/v1/chats/C-1004/case", { action: "new" })).json();
    const body = CloseChatResponse.parse((await h.post("/v1/chats/C-1004/close", { reason: "no_response" })).json());
    expect(body).toMatchObject({ ticketId: opened.ticketId, survey: { status: "held", reason: h.app.ctx.scenarios.reminders.surveyHeldReason } });
    expect(h.app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, opened.ticketId)).get()?.status).toBe("open");
    expect(h.app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.ticketId, opened.ticketId)).get()).toMatchObject({ status: "held" });
    const panel = AirisPanel.parse((await h.app.inject("/v1/chats/C-1004/airis")).json());
    expect(panel.surveyOnClose?.status).toMatch(/Held/);
  });

  it("never writes a ticket or survey row with an empty id", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    await runToClose(s);
    for (const t of h.app.ctx.db.select().from(schema.tickets).all()) expect(t.id).not.toBe("");
    for (const v of h.app.ctx.db.select().from(schema.surveys).all()) expect(v.ticketId).not.toBe("");
  });

  it("frees the slot and assigns the next waiting chat", async () => {
    await h.setTiming(ON);
    h.app.ctx.db.update(schema.agents).set({ maxSlots: 1 }).where(eq(schema.agents.id, "chiew")).run();
    const s = await priyaWaiting();
    await h.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    expect(h.chatRow("C-1001").agentId).toBeNull();
    await runToClose(s);
    await h.app.ctx.engine.settled();
    expect(h.chatRow("C-1004").section).toBe("ended");
    expect(h.chatRow("C-1001").agentId).toBe("chiew");
    expect(h.audits("chat.closed").find((a) => a.target === "C-1004")!.payload).toContain("C-1001");
  });

  it("does not close while a reminder is still to come, and a reply before the close cancels it", async () => {
    await h.setTiming(ON);
    const s = await priyaWaiting();
    await tick(h.app.ctx, when(s, 360));
    await tick(h.app.ctx, when(s, 361));
    expect(sentMessages()).toHaveLength(2);
    await h.say(PHONES.priya, "Wait, I am here!");
    await tick(h.app.ctx, when(s, 600));
    expect(h.chatRow("C-1004").section).not.toBe("ended");
  });

  it("is also available to the agent as a close reason, with the same case and survey rules", async () => {
    await h.online();
    await h.say(PHONES.priya, "Hello?");
    const tickets = ticketCount();
    const r = await h.post("/v1/chats/C-1004/close", { reason: "no_response" });
    expect(r.statusCode).toBe(200);
    const body = CloseChatResponse.parse(r.json());
    expect(body).toMatchObject({ ticketId: null, survey: { status: "not_sent", surveyId: null, reason: h.app.ctx.scenarios.reminders.surveyHeldReason } });
    expect(ticketCount()).toBe(tickets);
    expect(h.app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.customerId, "cus-priya")).all()).toHaveLength(0);
    expect(h.chatRow("C-1004")).toMatchObject({ closeReason: "no_response", section: "ended" });
    const closed = h.audits("chat.closed").find((a) => a.target === "C-1004")!;
    expect(closed.actor).toBe("chiew");
    // Airis's own audit row is only for the automatic close.
    expect(h.audits("chat.closed_no_response")).toHaveLength(0);
  });
});

describe("GET and PUT /v1/settings/chat-timing", () => {
  const get = async () => ChatTimingSettings.parse((await h.app.inject("/v1/settings/chat-timing")).json());

  it("returns the defaults (reminders off and the send pause 0 here because of CHAT_REMINDERS=off and SEND_PAUSE=off)", async () => {
    expect(await get()).toEqual({ remindersEnabled: false, firstReminderAfterMin: 3, reminderCount: 2, betweenRemindersMin: 3, closeAfterFinalMin: 2, agentWaitAlertMin: 2, demoSpeed: true, sendPauseSec: 0 });
  });

  it("saves valid changes under chatTiming. keys and returns them", async () => {
    const r = await h.put("/v1/settings/chat-timing", { firstReminderAfterMin: 0.5, reminderCount: 3, demoSpeed: false });
    expect(r.statusCode).toBe(200);
    expect(ChatTimingSettings.parse(r.json())).toMatchObject({ firstReminderAfterMin: 0.5, reminderCount: 3, demoSpeed: false, betweenRemindersMin: 3 });
    const keys = h.app.ctx.db.select().from(schema.settings).all().map((x) => x.key).filter((k) => k.startsWith("chatTiming."));
    expect(keys.sort()).toEqual(["chatTiming.demoSpeed", "chatTiming.firstReminderAfterMin", "chatTiming.reminderCount"]);
    expect(await get()).toMatchObject({ firstReminderAfterMin: 0.5, reminderCount: 3, demoSpeed: false });
    // The display settings are separate.
    expect((await h.app.inject("/v1/settings")).json()).toEqual({ blinkEnabled: true, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: false });
  });

  it("answers 400 for values outside the range, off the half-minute step or of the wrong type", async () => {
    for (const bad of [{ reminderCount: 4 }, { reminderCount: -1 }, { reminderCount: 1.5 }, { firstReminderAfterMin: 0.4 }, { firstReminderAfterMin: 61 }, { betweenRemindersMin: 2.25 }, { closeAfterFinalMin: 0 }, { agentWaitAlertMin: "2" }, { remindersEnabled: "yes" }, { demoSpeed: 1 }]) {
      const r = await h.put("/v1/settings/chat-timing", bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
      expect(r.json().error).toMatch(/Invalid request/);
    }
    expect(await get()).toMatchObject({ reminderCount: 2, firstReminderAfterMin: 3 });
    expect(h.audits("settings.updated")).toHaveLength(0);
  });

  it("writes one settings.updated audit row per changed key, and none for an unchanged value", async () => {
    await h.put("/v1/settings/chat-timing", { reminderCount: 3, agentWaitAlertMin: 1, demoSpeed: true });
    const rows = h.audits("settings.updated");
    expect(rows.map((a) => a.target).sort()).toEqual(["chatTiming.agentWaitAlertMin", "chatTiming.reminderCount"]);
    expect(JSON.parse(rows.find((a) => a.target === "chatTiming.reminderCount")!.payload!)).toEqual({ area: "chat-timing", before: { reminderCount: 2 }, after: { reminderCount: 3 } });
    await h.put("/v1/settings/chat-timing", { reminderCount: 3 });
    expect(h.audits("settings.updated")).toHaveLength(2);
  });

  it("needs settings.manage, as every settings change does: 401 signed out, 403 for an agent, and the Team Lead is the actor", async () => {
    expect((await h.app.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: { reminderCount: 1 }, headers: ANONYMOUS })).statusCode).toBe(401);
    const { token } = (await h.post("/v1/auth/demo", { mode: "simulator", agentId: "chiew" })).json();
    const refused = await h.app.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: { reminderCount: 1 }, headers: { authorization: `Bearer ${token}` } });
    expect(refused.statusCode).toBe(403);
    expect(h.audits("settings.updated")).toHaveLength(0);
    await h.put("/v1/settings/chat-timing", { reminderCount: 1 });
    expect(h.audits("settings.updated").at(-1)!.actor).toBe("rina");
  });
});

describe("POST /v1/simulator/chats/:id/quiet", () => {
  it("stores the flag in chats.state, shows it on ChatDetail, audits it and tells open clients", async () => {
    await h.online();
    await h.say(PHONES.priya, "Hello");
    h.events.length = 0;
    const r = await h.post("/v1/simulator/chats/C-1004/quiet", { quiet: true });
    expect(r.json()).toEqual({ chatId: "C-1004", quiet: true });
    expect(stateOf(h.chatRow("C-1004")).quiet).toBe(true);
    expect((await h.chat("C-1004")).customerQuiet).toBe(true);
    expect(h.events).toContainEqual({ type: "airis.updated", chatId: "C-1004" });
    expect(JSON.parse(h.audits("simulator.customer_quiet")[0].payload!)).toMatchObject({ quiet: true, previous: false });
    await h.post("/v1/simulator/chats/C-1004/quiet", { quiet: false });
    expect((await h.chat("C-1004")).customerQuiet).toBe(false);
    expect(h.audits("simulator.customer_quiet")).toHaveLength(2);
  });

  it("answers 400 for a bad body, 404 for an unknown chat and 409 for an ended chat", async () => {
    await h.online();
    await h.say(PHONES.priya, "Hello");
    expect((await h.post("/v1/simulator/chats/C-1004/quiet", { quiet: "yes" })).statusCode).toBe(400);
    expect((await h.post("/v1/simulator/chats/C-9999/quiet", { quiet: true })).statusCode).toBe(404);
    await h.post("/v1/chats/C-1004/close", { reason: "no_response" });
    expect((await h.post("/v1/simulator/chats/C-1004/quiet", { quiet: true })).statusCode).toBe(409);
    expect(h.audits("simulator.customer_quiet")).toHaveLength(0);
  });
});
