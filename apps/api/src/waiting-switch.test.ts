import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { SetWaitingResponse } from "@dairis/contracts";
import { tick } from "./chats/scheduler.js";
import { computeWait, reminderTagPattern, type WaitMessage } from "./chats/waiting.js";
import { parseState, stateOf } from "./airis/state.js";
import { at, useInboxApp } from "./inbox.helpers.js";

const TAG = reminderTagPattern("Airis to Customer · Reminder {number} of {of}, Sent for {agent}");
const GREETING = "Airis to Customer · Pulse Check Greeting, Sent for Chiew";
const m = (sender: WaitMessage["sender"], sec: number, tag: string | null = null): WaitMessage => ({ sender, tag, sentAt: at(sec) });
const chat = { agentId: "chiew", section: "active" };
const sw = (on: "agent" | "customer", sec: number) => ({ on, at: at(sec), by: "chiew" });

describe("computeWait with the switch", () => {
  it("applies: the side and the time come from the switch, lastCustomerAt stays", () => {
    expect(computeWait(chat, [m("customer", 10)], TAG, sw("customer", 20))).toEqual({ waitingOn: "customer", waitingSince: at(20), lastCustomerAt: at(10), setAt: at(20), source: "agent", note: null });
    expect(computeWait(chat, [m("customer", 10), m("agent", 15)], TAG, sw("agent", 20))).toMatchObject({ waitingOn: "agent", waitingSince: at(20), setAt: at(20) });
  });
  it("is ignored after a later customer message or a later agent message", () => {
    expect(computeWait(chat, [m("customer", 10), m("customer", 30)], TAG, sw("customer", 20))).toMatchObject({ waitingOn: "agent", waitingSince: at(30), setAt: null });
    expect(computeWait(chat, [m("customer", 10), m("agent", 30)], TAG, sw("customer", 20))).toMatchObject({ waitingOn: "customer", waitingSince: at(30), setAt: null });
  });
  it("still applies after a later Airis message to the customer", () => {
    expect(computeWait(chat, [m("customer", 10), m("airis", 30, GREETING)], TAG, sw("customer", 20))).toMatchObject({ waitingOn: "customer", waitingSince: at(20), setAt: at(20) });
  });
  it("is ignored on an ended or unassigned chat and with no customer-facing message", () => {
    expect(computeWait({ agentId: "chiew", section: "ended" }, [m("customer", 10)], TAG, sw("customer", 20))).toMatchObject({ waitingOn: null, setAt: null });
    expect(computeWait({ agentId: null, section: "warm" }, [m("customer", 10)], TAG, sw("customer", 20))).toMatchObject({ waitingOn: null, setAt: null });
    expect(computeWait(chat, [], TAG, sw("customer", 20))).toMatchObject({ waitingOn: null, setAt: null });
  });
  it("reads null for old chat state without waitSet", () => {
    expect(parseState('{"replies":2}').waitSet).toBeNull();
    expect(parseState(null).waitSet).toBeNull();
  });
});

const h = useInboxApp({ CHAT_REMINDERS: "off" });
const waiting = (id: string, body: unknown) => h.post(`/v1/chats/${id}/waiting`, body);
const summary = async (id: string) => (await h.list()).find((c) => c.id === id)!;
/** A message stamped after the switch, as a real send would be. */
function laterMessage(id: string, sender: "customer" | "agent" | "airis", afterIso: string, tag: string | null = null) {
  h.app.ctx.db.insert(schema.messages).values({ id: `late-${Math.random()}`, chatId: id, sender, text: "…", tag, checkResult: null, sentAt: new Date(Date.parse(afterIso) + 1000).toISOString() }).run();
}

describe("POST /v1/chats/{id}/waiting", () => {
  it("customer wrote last, set customer: switches, audits, publishes once, shows in the summary", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    h.events.length = 0;
    const r = await waiting("T-1", { waitingOn: "customer" });
    expect(r.statusCode).toBe(200);
    const body = SetWaitingResponse.parse(r.json());
    expect(body).toMatchObject({ chatId: "T-1", waitingOn: "customer" });
    expect(body.setAt).not.toBeNull();
    expect(body.waitingSince).toBe(body.setAt);
    expect(await summary("T-1")).toMatchObject({ waitingOn: "customer", waitingSince: body.setAt, waitLevel: null, waitingSetAt: body.setAt, lastCustomerAt: at(10) });
    expect(h.audits("chat.waiting_set")).toHaveLength(1);
    expect(JSON.parse(h.audits("chat.waiting_set")[0].payload as string)).toEqual({ waitingOn: "customer", automatic: "agent", cleared: false, note: null });
    expect(h.events.filter((e) => e.type === "chat.waiting_changed")).toEqual([{ type: "chat.waiting_changed", chatId: "T-1", waitingOn: "customer", waitLevel: null }]);
    expect(stateOf(h.chatRow("T-1")).waitSet).toMatchObject({ on: "customer", at: body.setAt, by: "chiew" });
  });

  it("then set agent: the switch is cleared and the summary is automatic again", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    await waiting("T-1", { waitingOn: "customer" });
    const r = await waiting("T-1", { waitingOn: "agent" });
    expect(r.json()).toMatchObject({ waitingOn: "agent", waitingSince: at(10), setAt: null });
    expect(await summary("T-1")).toMatchObject({ waitingOn: "agent", waitingSince: at(10), waitingSetAt: null });
    expect(stateOf(h.chatRow("T-1")).waitSet).toBeNull();
    expect(JSON.parse(h.audits("chat.waiting_set")[1].payload as string)).toEqual({ waitingOn: "agent", automatic: "agent", cleared: true, note: null });
  });

  it("agent wrote last, set agent: the wait level counts from the switch", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    h.msg("T-1", "agent", 20);
    const { setAt } = (await waiting("T-1", { waitingOn: "agent" })).json();
    const t = Date.parse(setAt);
    expect((await summary("T-1"))).toMatchObject({ waitingOn: "agent", waitingSince: setAt, waitLevel: "ok", waitingSetAt: setAt });
    h.events.length = 0;
    await tick(h.app.ctx, new Date(t + 119_000));
    await tick(h.app.ctx, new Date(t + 121_000));
    const levels = h.events.filter((e) => e.type === "chat.waiting_changed").map((e) => (e as { waitLevel: string | null }).waitLevel);
    expect(levels).toEqual(["ok", "overdue"]);
    const { listChats } = await import("./chats/views.js");
    expect(listChats(h.app.ctx, undefined, new Date(t + 121_000)).find((c) => c.id === "T-1")!.waitLevel).toBe("overdue");
  });

  it("the next customer or agent message ends the switch", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    const { setAt } = (await waiting("T-1", { waitingOn: "customer" })).json();
    laterMessage("T-1", "airis", setAt, GREETING);
    expect(await summary("T-1")).toMatchObject({ waitingOn: "customer", waitingSetAt: setAt });
    laterMessage("T-1", "customer", setAt);
    expect(await summary("T-1")).toMatchObject({ waitingOn: "agent", waitingSetAt: null });
    h.mkChat("T-2", "cus-mei");
    h.msg("T-2", "customer", 10);
    const r2 = (await waiting("T-2", { waitingOn: "customer" })).json();
    laterMessage("T-2", "agent", r2.setAt);
    expect(await summary("T-2")).toMatchObject({ waitingOn: "customer", waitingSetAt: null });
  });

  it("409 for ended, unassigned and empty chats; 404 unknown; 400 bad body", async () => {
    h.mkChat("E-1", "cus-nadia", { section: "ended" });
    h.msg("E-1", "customer", 1);
    h.mkChat("Q-1", "cus-mei", { agentId: null, section: "warm" });
    h.msg("Q-1", "customer", 1);
    h.mkChat("N-1", "cus-jason");
    const e = await waiting("E-1", { waitingOn: "agent" });
    expect([e.statusCode, e.json().message ?? e.json().error]).toEqual([409, "This chat has ended"]);
    const q = await waiting("Q-1", { waitingOn: "agent" });
    expect([q.statusCode, q.json().message ?? q.json().error]).toEqual([409, "This chat is still waiting for an agent"]);
    const n = await waiting("N-1", { waitingOn: "customer" });
    expect([n.statusCode, n.json().message ?? n.json().error]).toEqual([409, "Nothing has been said in this chat yet"]);
    expect((await waiting("NOPE", { waitingOn: "agent" })).statusCode).toBe(404);
    expect((await waiting("N-1", { waitingOn: "nobody" })).statusCode).toBe(400);
    expect((await waiting("N-1", {})).statusCode).toBe(400);
    expect(h.audits("chat.waiting_set")).toHaveLength(0);
  });
});

describe("the switch and reminders", () => {
  const sentReminders = (id: string) => h.messages(id).filter((x) => /Reminder \d of \d/.test(x.tag ?? ""));

  it("a switched Waiting on Agent gets no reminder and no auto-close, however long it waits", async () => {
    await h.setTiming({ remindersEnabled: true });
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    h.msg("T-1", "agent", 20);
    const { setAt } = (await waiting("T-1", { waitingOn: "agent" })).json();
    await tick(h.app.ctx, new Date(Date.parse(setAt) + 3600_000));
    await tick(h.app.ctx, new Date(Date.parse(setAt) + 86_400_000));
    expect(sentReminders("T-1")).toHaveLength(0);
    expect(h.chatRow("T-1").section).not.toBe("ended");
  });

  it("a switched Waiting on Customer gets reminder 1 after firstReminderAfterMin from the switch, not from the customer's message", async () => {
    await h.setTiming({ remindersEnabled: true });
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    const { setAt } = (await waiting("T-1", { waitingOn: "customer" })).json();
    const first = Date.parse(setAt) + 180_000;
    // Long past the customer's message, but not yet the first reminder time counted from the switch.
    await tick(h.app.ctx, new Date(first - 1000));
    expect(sentReminders("T-1")).toHaveLength(0);
    expect((await summary("T-1")).reminders).toMatchObject({ sent: 0, nextAt: new Date(first).toISOString() });
    await tick(h.app.ctx, new Date(first));
    expect(sentReminders("T-1")).toHaveLength(1);
    // The reminder is an Airis message: the switch is still on.
    expect(await summary("T-1")).toMatchObject({ waitingOn: "customer", waitingSince: setAt, waitingSetAt: setAt });
  });
});
