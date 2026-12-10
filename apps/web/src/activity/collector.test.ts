import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PostActivitySignals } from "@dairis/contracts";
import type { PostActivitySignals as Body } from "@dairis/contracts";
import { FLUSH_MS, HEARTBEAT_MS, INPUT_GAP_MS, MAX_BATCH, createCollector, newTabId, type SendResult } from "./collector";

const T0 = Date.parse("2026-12-10T02:00:00.000Z");
type Sent = { body: Body; keepalive: boolean };

function setup(opts: { visible?: boolean; focused?: boolean; result?: SendResult } = {}) {
  const sent: Sent[] = [];
  let result: SendResult = opts.result ?? { ok: true, retry: false };
  const c = createCollector({
    surface: "workbench",
    tabId: "tab-12345678",
    visible: opts.visible ?? true,
    focused: opts.focused ?? true,
    send: async (body, keepalive) => { sent.push({ body, keepalive }); return result; },
  });
  return { c, sent, kinds: (i: number) => sent[i].body.signals.map((s) => s.kind), setResult: (r: SendResult) => { result = r; } };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

describe("focus signal collector", () => {
  it("holds signals until the tracking setting is known, then sends them every 5 s as one batch", async () => {
    const { c, sent, kinds } = setup();
    c.setChat("C-1001", true);
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    expect(sent).toHaveLength(0);
    c.setTracking(true);
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(sent).toHaveLength(1);
    expect(sent[0].keepalive).toBe(false);
    expect(sent[0].body).toMatchObject({ tabId: "tab-12345678", surface: "workbench" });
    expect(kinds(0)).toEqual(["app_visible", "window_focus", "chat_selected"]);
    expect(sent[0].body.signals[2].chatId).toBe("C-1001");
    // Every batch fits the contract.
    expect(PostActivitySignals.safeParse(sent[0].body).success).toBe(true);
    // Nothing new, nothing sent.
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing while tracking is off, and starts from a fresh snapshot when it comes back on", async () => {
    const { c, sent, kinds } = setup();
    c.setChat("C-1001", false);
    c.setTracking(false);
    c.input();
    c.setFocused(false);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(sent).toHaveLength(0);
    expect(c.pending()).toEqual([]);
    c.setTracking(true);
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(kinds(0)).toEqual(["app_visible", "window_blur", "chat_selected", "compose_start"]);
  });

  it("keeps input to one signal in any 5 s", async () => {
    // Tracking not known yet: signals are held, so the queue shows them all.
    const { c } = setup();
    c.input(); c.input();
    await vi.advanceTimersByTimeAsync(INPUT_GAP_MS - 1);
    c.input();
    await vi.advanceTimersByTimeAsync(1);
    c.input();
    expect(c.pending().filter((s) => s.kind === "input")).toHaveLength(2);
  });

  it("sends a heartbeat every 20 s while the page is visible, and none while it is hidden", async () => {
    const { c, sent } = setup();
    c.setTracking(true);
    // The heartbeat at 20 s leaves with the next 5 s batch.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS + FLUSH_MS);
    const beats = () => sent.flatMap((s) => s.body.signals).filter((s) => s.kind === "heartbeat").length;
    expect(beats()).toBe(1);
    c.setVisible(false);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(beats()).toBe(1);
  });

  it("reports compose start and end from emptiness alone, and ends composing on the old chat before a switch", async () => {
    const { c } = setup();
    c.setTracking(true);
    c.setChat("C-1", true);
    c.setChat("C-1", false);
    c.setChat("C-1", false);
    c.setChat("C-2", true);
    c.setChat(null, true);
    const tail = c.pending().slice(2).map((s) => `${s.kind}:${s.chatId}`);
    expect(tail).toEqual(["chat_selected:C-1", "compose_start:C-1", "compose_end:C-1", "chat_selected:C-2", "chat_cleared:null"]);
  });

  it("sends app_hidden at once with keepalive when the page hides", async () => {
    const { c, sent, kinds } = setup();
    c.setTracking(true);
    c.setChat("C-1", true);
    c.pageHide();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].keepalive).toBe(true);
    expect(kinds(0).at(-1)).toBe("app_hidden");
    // Hiding the tab (visibilitychange) does the same.
    const second = setup();
    second.c.setTracking(true);
    second.c.setVisible(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(second.sent[0].keepalive).toBe(true);
    expect(second.kinds(0).at(-1)).toBe("app_hidden");
  });

  it("puts a batch back after a network failure, and drops one the API refused", async () => {
    const { c, sent, setResult } = setup({ result: { ok: false, retry: true } });
    c.setTracking(true);
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(sent).toHaveLength(1);
    expect(c.pending()).toHaveLength(2);
    setResult({ ok: true, retry: false });
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(sent[1].body.signals.map((s) => s.kind)).toEqual(["app_visible", "window_focus"]);
    expect(c.pending()).toHaveLength(0);
    setResult({ ok: false, retry: false });
    c.input();
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(c.pending()).toHaveLength(0);
  });

  it("splits a long backlog into batches of at most 200", async () => {
    const { c, sent } = setup();
    for (let i = 0; i < 250; i += 1) { c.input(); vi.setSystemTime(Date.now() + INPUT_GAP_MS); }
    c.setTracking(true);
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(sent.map((s) => s.body.signals.length)).toEqual([MAX_BATCH, 52]);
  });

  it("never sends text, keys or positions: each signal is kind, chatId and time", async () => {
    const { c, sent } = setup();
    c.setTracking(true);
    c.setChat("C-1", false);
    c.input();
    c.setFocused(false);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    for (const s of sent.flatMap((x) => x.body.signals)) expect(Object.keys(s).sort()).toEqual(["at", "chatId", "kind"]);
  });

  it("clears the chat and sends the last batch with keepalive when the screen goes, then stops", async () => {
    const { c, sent, kinds } = setup();
    c.setTracking(true);
    c.setChat("C-1", false);
    c.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent[0].keepalive).toBe(true);
    expect(kinds(0).slice(-2)).toEqual(["compose_end", "chat_cleared"]);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(sent).toHaveLength(1);
  });

  it("stamps each signal with the browser time", () => {
    const { c } = setup();
    vi.setSystemTime(T0 + 7_000);
    c.input();
    expect(c.pending().at(-1)?.at).toBe("2026-12-10T02:00:07.000Z");
  });
});

describe("tab id", () => {
  it("is long enough for the contract and differs between tabs", () => {
    const a = newTabId();
    const b = newTabId();
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(a).not.toBe(b);
  });
});
