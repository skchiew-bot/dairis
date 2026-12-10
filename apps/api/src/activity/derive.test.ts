import { describe, expect, it } from "vitest";
import { FocusSession } from "@dairis/contracts";
import { dayFigures, deriveFocusSessions, deriveTabStates, personTotals, switchesPerHour, union, type DeriveInput, type RawSignal } from "./derive.js";

/** Focus sessions (docs/agent-activity.md section 3). Pure: no app, no database. */
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const sig = (kind: string, chatId: string | null, sec: number, o: Partial<RawSignal> = {}): RawSignal => ({ personId: "chiew", tabId: "tab-one", surface: "workbench", kind, chatId, at: at(sec), ...o });
const derive = (signals: RawSignal[], nowSec: number, extra: Partial<DeriveInput> = {}) =>
  deriveFocusSessions({ signals, now: new Date(T0 + nowSec * 1000), activeWindowSec: 15, staleAfterSec: 75, people: { chiew: { name: "Chiew", role: "Agent" }, rina: { name: "Rina K.", role: "Team Lead" } }, ...extra });
/** These signal lists leave out the 20 s heartbeats, so a long stale window keeps the tab alive between them. */
const ALIVE = { staleAfterSec: 10_000 };
const brief = (s: ReturnType<typeof derive>[number]) => ({ chatId: s.chatId, from: (s.startMs - T0) / 1000, to: (s.endMs - T0) / 1000, endReason: s.endReason });

describe("deriveFocusSessions: end reasons", () => {
  it("switched: another chat opens; the new session stays open with endedAt null", () => {
    const s = derive([sig("chat_selected", "A", 0), sig("chat_selected", "B", 30), sig("heartbeat", "B", 50)], 60);
    expect(s.map(brief)).toEqual([{ chatId: "A", from: 0, to: 30, endReason: "switched" }, { chatId: "B", from: 30, to: 60, endReason: "open" }]);
    expect(s[1].endedAt).toBeNull();
    expect(s[0]).toMatchObject({ focusSec: 30, personName: "Chiew", role: "Agent", surface: "workbench", channel: "whatsapp" });
    for (const x of s) expect(FocusSession.safeParse(x).success).toBe(true);
  });

  it("switched also when a signal names another chat without chat_selected", () => {
    expect(derive([sig("chat_selected", "A", 0), sig("heartbeat", "B", 20)], 30).map(brief)).toEqual([{ chatId: "A", from: 0, to: 20, endReason: "switched" }, { chatId: "B", from: 20, to: 30, endReason: "open" }]);
  });

  it("cleared: no chat is open any more", () => {
    expect(derive([sig("chat_selected", "A", 0), sig("chat_cleared", null, 20), sig("heartbeat", null, 40)], 50).map(brief)).toEqual([{ chatId: "A", from: 0, to: 20, endReason: "cleared" }]);
  });

  it("app_hidden and window_blur end the session; it starts again when the app is visible and focused", () => {
    const s = derive([sig("chat_selected", "A", 0), sig("app_hidden", "A", 10), sig("app_visible", "A", 40), sig("window_blur", "A", 50), sig("chat_selected", "B", 55), sig("window_focus", "B", 70)], 80);
    expect(s.map(brief)).toEqual([
      { chatId: "A", from: 0, to: 10, endReason: "app_hidden" },
      { chatId: "A", from: 40, to: 50, endReason: "window_blur" },
      { chatId: "B", from: 70, to: 80, endReason: "open" },
    ]);
  });

  it("stale: a tab silent for staleAfterSec ends at its last signal, and a later signal starts a new session", () => {
    expect(derive([sig("chat_selected", "A", 0), sig("heartbeat", "A", 20)], 200).map(brief)).toEqual([{ chatId: "A", from: 0, to: 20, endReason: "stale" }]);
    // Within staleAfterSec of the last signal the session is still open.
    expect(derive([sig("chat_selected", "A", 0), sig("heartbeat", "A", 20)], 95).map(brief)).toEqual([{ chatId: "A", from: 0, to: 95, endReason: "open" }]);
    expect(derive([sig("chat_selected", "A", 0), sig("heartbeat", "A", 20), sig("heartbeat", "A", 300)], 320).map(brief)).toEqual([
      { chatId: "A", from: 0, to: 20, endReason: "stale" },
      { chatId: "A", from: 300, to: 320, endReason: "open" },
    ]);
  });

  it("chat_closed: the session ends at the close, and no session opens on the closed chat", () => {
    const closes = { A: at(30) };
    expect(derive([sig("chat_selected", "A", 0), sig("heartbeat", "A", 20), sig("heartbeat", "A", 40)], 60, { closes }).map(brief)).toEqual([{ chatId: "A", from: 0, to: 30, endReason: "chat_closed" }]);
    // The close comes before the tab would count as stale, so it is chat_closed even with no later signal.
    expect(derive([sig("chat_selected", "A", 0), sig("heartbeat", "A", 20)], 300, { closes: { A: at(50) } }).map(brief)).toEqual([{ chatId: "A", from: 0, to: 50, endReason: "chat_closed" }]);
    expect(derive([sig("chat_selected", "A", 100)], 120, { closes }).map(brief)).toEqual([]);
  });

  it("does not open a session while the window is blurred", () => {
    expect(derive([sig("window_blur", null, 0), sig("chat_selected", "A", 10), sig("window_focus", "A", 20)], 30).map(brief)).toEqual([{ chatId: "A", from: 20, to: 30, endReason: "open" }]);
  });
});

describe("deriveFocusSessions: figures", () => {
  it("active handling is the union of input windows, compose spans and the person's API actions, clipped to the session", () => {
    const signals = [sig("chat_selected", "A", 0), sig("input", "A", 0), sig("input", "A", 10), sig("compose_start", "A", 200), sig("input", "A", 205), sig("compose_end", "A", 230), sig("chat_cleared", null, 300)];
    const actions = [
      { personId: "chiew", chatId: "A", at: at(100) },
      { personId: "rina", chatId: "A", at: at(150) },
      { personId: "chiew", chatId: "B", at: at(160) },
    ];
    const [s] = derive(signals, 400, { actions, ...ALIVE });
    // [0,25] from two overlapping inputs, [100,115] from the action, [200,230] compose (the input inside it counts once).
    expect(s).toMatchObject({ focusSec: 300, activeSec: 70, inactiveSec: 230, composeSec: 30, actions: 1, endReason: "cleared" });
  });

  it("clips an input window at the session end and never reports more active than focus", () => {
    const [s] = derive([sig("chat_selected", "A", 0), sig("input", "A", 5), sig("chat_cleared", null, 10)], 20);
    expect(s).toMatchObject({ focusSec: 10, activeSec: 5, inactiveSec: 5 });
  });

  it("an open compose span runs to now, inside the session", () => {
    const [s] = derive([sig("chat_selected", "A", 0), sig("compose_start", "A", 40), sig("heartbeat", "A", 50)], 60);
    expect(s).toMatchObject({ focusSec: 60, composeSec: 20, activeSec: 20 });
  });

  it("responded: a reply delivered or held in the chat during the session", () => {
    const signals = [sig("chat_selected", "A", 0), sig("chat_selected", "B", 100), sig("chat_cleared", null, 200)];
    const s = derive(signals, 300, { responses: [{ chatId: "A", at: at(50) }, { chatId: "A", at: at(150) }, { chatId: "C", at: at(160) }], ...ALIVE });
    expect(s.map((x) => [x.chatId, x.responded])).toEqual([["A", true], ["B", false]]);
  });

  it("is deterministic: the same signals in any order give the same sessions", () => {
    const signals = [sig("chat_selected", "A", 0), sig("input", "A", 3), sig("chat_selected", "B", 30), sig("window_blur", "B", 40), sig("window_focus", "B", 45), sig("chat_cleared", null, 60)];
    const a = derive(signals, 100);
    expect(derive([...signals].reverse(), 100)).toEqual(a);
    expect(derive(signals, 100)).toEqual(a);
  });

  it("keeps two tabs of one person apart, and counts their overlap once per person", () => {
    const signals = [
      sig("chat_selected", "A", 0, { tabId: "tab-one" }),
      sig("chat_cleared", null, 100, { tabId: "tab-one" }),
      sig("chat_selected", "A", 50, { tabId: "tab-two" }),
      sig("chat_cleared", null, 150, { tabId: "tab-two" }),
    ];
    const s = derive(signals, 200, ALIVE);
    expect(s.map((x) => [x.tabId, x.focusSec])).toEqual([["tab-one", 100], ["tab-two", 100]]);
    expect(personTotals(s).focusMs).toBe(150_000);
    expect(dayFigures(s, T0, T0 + 200_000, 0)).toMatchObject({ focusSec: 150, sessions: 2 });
  });

  it("works out the day figures: switches, switches per hour, focus losses and sessions without a response", () => {
    const signals = [sig("chat_selected", "A", 0), sig("chat_selected", "B", 60), sig("chat_selected", "A", 120), sig("app_hidden", "A", 180), sig("app_visible", "A", 200), sig("window_blur", "A", 260)];
    const s = derive(signals, 300, { responses: [{ chatId: "B", at: at(90) }] });
    expect(dayFigures(s, T0, T0 + 300_000, 1)).toEqual({ focusSec: 240, activeSec: 0, inactiveFocusSec: 240, composeSec: 0, sessions: 4, sessionsWithoutResponse: 3, switches: 2, switchesPerHour: 30, focusLosses: 2, responses: 1 });
    expect(switchesPerHour(3, 59)).toBe(0);
    expect(switchesPerHour(1, 1800)).toBe(2);
  });

  it("reports what each tab shows now", () => {
    const tabs = deriveTabStates({ signals: [sig("chat_selected", "A", 0), sig("app_hidden", "A", 10), sig("chat_selected", "B", 0, { tabId: "tab-two" })], now: new Date(T0 + 30_000), activeWindowSec: 15, staleAfterSec: 75 });
    expect(tabs.map((t) => ({ tab: t.tabId, chat: t.chatId, visible: t.visible, focused: t.focused, stale: t.stale, open: t.openSessionId !== null }))).toEqual([
      { tab: "tab-one", chat: "A", visible: false, focused: true, stale: false, open: false },
      { tab: "tab-two", chat: "B", visible: true, focused: true, stale: false, open: true },
    ]);
  });

  it("union merges overlaps and drops empty spans", () => {
    expect(union([[5, 10], [0, 6], [20, 20], [12, 15]])).toEqual([[0, 10], [12, 15]]);
  });
});
