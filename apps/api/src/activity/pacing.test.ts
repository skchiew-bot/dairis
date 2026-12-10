import { describe, expect, it } from "vitest";
import { PacingFigures, type WaitSpan } from "@dairis/contracts";
import { companyWaitAt, pacingFigures, pausesOf, pauseSecOf, type PacingChat } from "./pacing.js";

/** Cooldown effectiveness (docs/behavioral-intelligence.md 5.3). Pure: exact timelines, no app. */
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const ms = (sec: number) => T0 + sec * 1000;
const m = (sender: string, sec: number) => ({ sender, sentAt: at(sec) });
const span = (party: WaitSpan["party"], from: number, to: number | null): WaitSpan => ({ party, from: at(from), to: to === null ? null : at(to) });

/**
 * Chiew has A and B on WhatsApp (30 s pause) and C on Email (no pause, answered at 20, so C never waits); Farah has D.
 * A: customer 0, Chiew 100 (pause 1, the customer replies at 115), Chiew 200 (pause 3, runs the full 30 s).
 * B: customer 50, Chiew 120 (pause 2, the customer replies at 150), Chiew 210 (pause 4, runs the full 30 s).
 * Chiew opens B at 105 (in pause 1) and at 205 (in pause 3); in pause 3 the reply at 210 serves B, who had waited since 150.
 */
const A: PacingChat = { chatId: "A", agentId: "chiew", pauseSec: 30, messages: [m("customer", 0), m("agent", 100), m("customer", 115), m("agent", 200)], spans: [span("agent", 0, 100), span("customer", 100, 115), span("agent", 115, 200), span("customer", 200, null)] };
const B: PacingChat = { chatId: "B", agentId: "chiew", pauseSec: 30, messages: [m("customer", 50), m("agent", 120), m("customer", 150), m("agent", 210)], spans: [span("agent", 50, 120), span("customer", 120, 150), span("agent", 150, 210), span("customer", 210, null)] };
const C: PacingChat = { chatId: "C", agentId: "chiew", pauseSec: 0, messages: [m("customer", 10), m("agent", 20), m("agent", 300)], spans: [span("agent", 10, 20), span("customer", 20, null)] };
const D: PacingChat = { chatId: "D", agentId: "farah", pauseSec: 30, messages: [m("customer", 0), m("agent", 400)], spans: [span("agent", 0, 400), span("customer", 400, null)] };
const sessions = [
  { personId: "chiew", chatId: "B", startMs: ms(105) },
  { personId: "chiew", chatId: "A", startMs: ms(160) },
  { personId: "chiew", chatId: "B", startMs: ms(205) },
  // Farah opening A in her own pause is her redirect, not Chiew's.
  { personId: "farah", chatId: "A", startMs: ms(410) },
];
const input = { chats: [A, B, C, D], sessions, dayStart: ms(-3600), nowMs: ms(1000) };

describe("pausesOf", () => {
  const pauses = pausesOf(input);
  const brief = pauses.map((p) => [p.agentId, p.chatId, (p.startMs - T0) / 1000, (p.endMs - T0) / 1000, p.redirected, p.servedOther, p.otherWaitAtStartSec, p.otherWaitAtEndSec]);

  it("starts a pause at each delivered agent reply on a channel with a send pause, ended by the configured seconds or the customer's reply", () => {
    expect(brief).toEqual([
      // A1: B has waited since 50; opened B at 105.
      ["chiew", "A", 100, 115, true, false, 50, 65],
      // B1: A has waited since 115.
      ["chiew", "B", 120, 150, false, false, 5, 35],
      // A3: B has waited since 150 at the start; the reply at 210 served B; nobody waits at the end.
      ["chiew", "A", 200, 230, true, true, 50, 0],
      // B4: nobody else waits.
      ["chiew", "B", 210, 240, false, false, null, 0],
      // Farah has no other chat: nobody else of hers waits. She opened A during the pause.
      ["farah", "D", 400, 430, true, false, null, 0],
    ]);
  });

  it("no pause on Email, none before today, and a running pause ends now", () => {
    expect(pauses.some((p) => p.chatId === "C")).toBe(false);
    expect(pausesOf({ ...input, dayStart: ms(150) }).map((p) => p.startMs)).toEqual([ms(200), ms(210), ms(400)]);
    const running = pausesOf({ ...input, nowMs: ms(215) }).filter((p) => p.chatId === "A" && p.startMs === ms(200))[0];
    expect((running.endMs - T0) / 1000).toBe(215);
  });

  it("a second reply in the same chat ends the pause it was sent in", () => {
    const quick: PacingChat = { ...A, chatId: "Q", messages: [m("customer", 0), m("agent", 100), m("agent", 110)] };
    expect(pausesOf({ chats: [quick], sessions: [], dayStart: 0, nowMs: ms(1000) }).map((p) => [(p.startMs - T0) / 1000, (p.endMs - T0) / 1000])).toEqual([[100, 110], [110, 140]]);
  });
});

describe("pacingFigures", () => {
  it("counts pauses, redirects and customers served, averages the other customers' longest wait over pauses that had one, and passes the overrides through", () => {
    const chiew = pausesOf(input).filter((p) => p.agentId === "chiew");
    const f = pacingFigures(chiew, 2, 1);
    expect(PacingFigures.parse(f)).toEqual(f);
    // Waits at start 50, 5, 50 (B4 had nobody waiting): 35. At end 65, 35, 0: 33.
    expect(f).toEqual({ pauses: 4, redirected: 2, servedOther: 1, overrides: 2, essentialBypasses: 1, redirectRate: 0.5, avgOtherWaitAtStartSec: 35, avgOtherWaitAtEndSec: 33 });
  });

  it("is all zeros with no pauses", () => {
    expect(pacingFigures([], 0, 0)).toEqual({ pauses: 0, redirected: 0, servedOther: 0, overrides: 0, essentialBypasses: 0, redirectRate: 0, avgOtherWaitAtStartSec: 0, avgOtherWaitAtEndSec: 0 });
  });

  it("rounds the redirect rate to two decimals", () => {
    const p = pausesOf(input).filter((x) => x.agentId === "chiew").slice(0, 3);
    expect(pacingFigures(p, 0, 0).redirectRate).toBe(0.67);
  });
});

describe("helpers", () => {
  it("companyWaitAt counts an unbroken run of agent, internal and external, and nothing while the customer is the one waited on", () => {
    const spans = [span("queue", 0, 10), span("agent", 10, 50), span("internal", 50, 100), span("external", 100, 150), span("customer", 150, null)];
    expect(companyWaitAt(spans, ms(80), ms(1000))).toBe(70_000);
    expect(companyWaitAt(spans, ms(149), ms(1000))).toBe(139_000);
    expect(companyWaitAt(spans, ms(5), ms(1000))).toBeNull();
    expect(companyWaitAt(spans, ms(200), ms(1000))).toBeNull();
  });

  it("pauseSecOf: the channel's pause, the Live Chat setting when set, none on Email", () => {
    expect([pauseSecOf("whatsapp", 30, 20), pauseSecOf("live_chat", 30, 20), pauseSecOf("live_chat", 30, null), pauseSecOf("email", 30, 20)]).toEqual([30, 20, 30, 0]);
  });
});
