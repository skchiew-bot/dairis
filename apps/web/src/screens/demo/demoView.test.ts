import { describe, expect, it } from "vitest";
import { DemoChatState, type AgentBrief, type AssistOffer, type ChatSummary, type DemoEvent, type DemoScenarioSet } from "@dairis/contracts";
import type { z } from "zod";
import {
  CATEGORY_ORDER, CHANNEL_LOOK, canControlDemo, categoryCounts, filterEvents, goldLines, healthTables, mergeEvents, msLabel, pickChat, pickerChats, routeTone, runLabel,
  shortId, stateRows,
} from "./demoView";

const T0 = "2026-12-10T02:00:00.000Z";
const at = (sec: number) => new Date(Date.parse(T0) + sec * 1000).toISOString();
const now = (sec: number) => Date.parse(T0) + sec * 1000;

const ev = (id: string, category: DemoEvent["category"], chatId: string | null = "C-1102", extra: Partial<DemoEvent> = {}): DemoEvent => ({
  id, at: T0, category, action: "chat.assigned", actor: "Airis", chatId, correlationId: null, summary: "Chat assigned", latencyMs: null, ...extra,
});
type Summary = z.infer<typeof ChatSummary>;
const chat = (id: string, section: Summary["section"], createdAt: string): Summary => ({ id, section, createdAt, customerName: id, channel: "email" }) as unknown as Summary;
const state = (over: Partial<z.input<typeof DemoChatState>> = {}) =>
  DemoChatState.parse({ chatId: "C-1102", customerName: "Mei Ling", channel: "whatsapp", pendingParty: null, pendingSource: null, pendingSince: null, sendPausedUntil: null, burstCount: 0, ...over });

describe("Demo Control Center event stream", () => {
  it("puts the incoming page on top, drops repeats and keeps at most the cap", () => {
    const prev = [ev("e3", "agent"), ev("e2", "agent"), ev("e1", "system")];
    const merged = mergeEvents(prev, [ev("e5", "ai"), ev("e4", "airis"), ev("e3", "agent")]);
    expect(merged.map((e) => e.id)).toEqual(["e5", "e4", "e3", "e2", "e1"]);
    expect(mergeEvents(prev, [ev("e4", "ai")], 2).map((e) => e.id)).toEqual(["e4", "e3"]);
  });

  it("filters by category and by the selected chat, and counts per category", () => {
    const list = [ev("a", "channel"), ev("b", "ai", "C-1104"), ev("c", "governance", null), ev("d", "channel", "C-1104")];
    expect(filterEvents(list, new Set(["channel"])).map((e) => e.id)).toEqual(["a", "d"]);
    expect(filterEvents(list, new Set(CATEGORY_ORDER), "C-1104").map((e) => e.id)).toEqual(["b", "d"]);
    expect(filterEvents(list, new Set()).length).toBe(0);
    const counts = categoryCounts(list);
    expect(counts).toEqual({ channel: 2, behaviour: 0, airis: 0, agent: 0, ai: 1, governance: 1, system: 0 });
  });

  it("shortens correlation ids and labels latency", () => {
    expect(shortId("demo-0123456789abcdef")).toBe("demo-012…");
    expect(shortId("short")).toBe("short");
    expect(shortId(null)).toBe("");
    expect(msLabel(84.6)).toBe("85 ms");
    expect(msLabel(1240)).toBe("1.2 s");
    expect(msLabel(null)).toBe("");
  });
});

describe("Demo Control Center chat picker and run label", () => {
  const chats = [chat("C-1101", "ended", at(0)), chat("C-1102", "active", at(10)), chat("C-1104", "warm", at(20))];

  it("keeps the chosen chat, else the newest open chat, else the newest one", () => {
    expect(pickChat(chats, "C-1101")).toBe("C-1101");
    expect(pickChat(chats, "C-9999")).toBe("C-1104");
    expect(pickChat([chat("C-1101", "ended", at(0))], null)).toBe("C-1101");
    expect(pickChat([], "C-1102")).toBeNull();
  });

  it("lists open chats first, then by arrival", () => {
    expect(pickerChats(chats).map((c) => c.id)).toEqual(["C-1102", "C-1104", "C-1101"]);
  });

  it("names the running set, or the scripted run before any set", () => {
    const sets = [{ id: "live_chat", title: "Scenario B · Live Chat" }] as DemoScenarioSet[];
    expect(runLabel(null, sets)).toBe("Scripted Run · No Set Started");
    expect(runLabel({ setId: null, startedAt: null, resetSec: null, run: 0, chats: [] }, sets)).toBe("Scripted Run · No Set Started");
    expect(runLabel({ setId: "live_chat", startedAt: "2026-12-10T02:02:00.000Z", resetSec: 0.4, run: 3, chats: [] }, sets)).toBe("Scenario B · Live Chat · Run 3 · Started 10:02 am");
  });
});

describe("Demo Control Center state panel", () => {
  it("shows one row per state, in order, with the API's values", () => {
    const rows = stateRows(state(), now(0));
    expect(rows.map((r) => r.key)).toEqual(["focus", "cooldown", "pending", "burst", "struggle", "assist"]);
    expect(rows.find((r) => r.key === "focus")).toMatchObject({ value: "Not in Focus", tone: "neutral" });
    expect(rows.find((r) => r.key === "struggle")).toMatchObject({ value: "Not Tracked" });
  });

  it("counts the cooldown and the burst down from the API's times", () => {
    const s = state({ sendPausedUntil: at(12), burstCount: 3, burstSettlesAt: at(5), focus: [{ personName: "Aisyah", since: at(-90) }] });
    const rows = stateRows(s, now(0));
    expect(rows.find((r) => r.key === "cooldown")).toMatchObject({ value: "12 s Left", tone: "info" });
    expect(rows.find((r) => r.key === "burst")).toMatchObject({ value: "3 Messages", detail: "Still writing · settles in 5 s", tone: "watch" });
    expect(rows.find((r) => r.key === "focus")).toMatchObject({ value: "Aisyah", tone: "ok" });
    const later = stateRows(s, now(20));
    expect(later.find((r) => r.key === "cooldown")).toMatchObject({ value: "Ready" });
    expect(later.find((r) => r.key === "burst")).toMatchObject({ detail: "Settled", tone: "info" });
  });

  it("names the pending party and its source", () => {
    const rows = stateRows(state({ pendingParty: "internal", pendingSource: "airis", pendingNote: "Billing team", pendingSince: at(-60) }), now(0));
    const p = rows.find((r) => r.key === "pending")!;
    expect(p.value).toBe("Waiting on Internal Team");
    expect(p.detail).toContain("Detected by Airis");
    expect(p.detail).toContain("Billing team");
  });

  it("blinks only for Needs Help, in the bold critical tone; captions are sentence case", () => {
    const help = stateRows(state({ struggleLevel: "help", struggleCause: "Complex Case", struggleSince: at(-30) }), now(0)).find((r) => r.key === "struggle")!;
    expect(help).toMatchObject({ value: "Needs Help", tone: "critical", blink: true });
    const watch = stateRows(state({ struggleLevel: "watch" }), now(0)).find((r) => r.key === "struggle")!;
    expect(watch.blink).toBeFalsy();
    for (const r of stateRows(state({ pendingParty: "agent", pendingSource: "rule", pendingSince: at(-5), sendPausedUntil: at(3) }), now(0))) {
      if (r.detail) expect(r.detail[0]).toBe(r.detail[0].toUpperCase());
    }
  });

  it("says Email has no cooldown and no burst note", () => {
    const rows = stateRows(state({ channel: "email" }), now(0));
    expect(rows.find((r) => r.key === "cooldown")!.detail).toBe("Email has no cooldown");
    expect(rows.find((r) => r.key === "burst")!.detail).toBe("Email has no burst note");
    expect(CHANNEL_LOOK.email.kind).toBe("mail");
    expect(CHANNEL_LOOK.whatsapp.kind).toBe("bubbles");
  });
});

describe("Demo Control Center recommendations and API status", () => {
  const brief: AgentBrief = {
    now: "Home WiFi drops every evening",
    soFar: ["Identity verified"],
    next: { text: "Ask for the router model", source: "airis" },
    classification: { categoryId: "cat-1", scenarioId: "mei-ling-wifi", label: "Broadband fault", strength: "strong", basis: "Customer said: \"keeps dropping\"" },
    article: { id: "KB-3201", title: "Evening WiFi drops", version: 2, approvedAt: T0 },
    goldCase: null,
    playbook: null,
    recommendationKey: null,
  };
  const assist: AssistOffer = {
    offerId: "aud-1",
    goldCase: { id: "GC-0007", title: "Evening WiFi drops fixed by channel change", relevance: { score: 0.82, reasons: ["Same category: Broadband fault"], current: true, reviewBy: null, version: 1 } },
    playbook: null,
    article: null,
    steps: ["Check the router channel", "Move to 5 GHz"],
    why: "The agent has been on this chat for 6 min with no reply",
  };

  it("lists the offered Gold Case first, then the brief", () => {
    const lines = goldLines(brief, assist);
    expect(lines.map((l) => l.key)).toEqual(["assist-gold", "now", "class", "article", "next"]);
    expect(lines[0]).toMatchObject({ value: "GC-0007 · Evening WiFi drops fixed by channel change", tag: "Relevance 82%", steps: ["Check the router channel", "Move to 5 GHz"] });
    expect(lines.find((l) => l.key === "class")).toMatchObject({ tag: "Strong Match", tone: "ok" });
    expect(lines.find((l) => l.key === "next")).toMatchObject({ tag: "From Airis" });
  });

  it("adds the brief's most relevant Gold Case with its relevance, unless it is the one already offered", () => {
    const goldCase = { id: "GC-0009", title: "Router reset after an outage", relevance: { score: 0.64, reasons: ["Same category: Broadband fault", "Same channel: WhatsApp"], current: true, reviewBy: null, version: 2 } };
    const lines = goldLines({ ...brief, goldCase }, null);
    expect(lines.find((l) => l.key === "gold")).toMatchObject({ label: "Most Relevant Gold Case", value: "GC-0009 · Router reset after an outage", tag: "Relevance 64%", detail: "Same category: Broadband fault · Same channel: WhatsApp" });
    expect(goldLines({ ...brief, goldCase: { ...goldCase, id: "GC-0007" } }, assist).filter((l) => l.key === "gold")).toEqual([]);
  });

  it("counts a playbook's linked Gold Cases, and is empty with no brief and no offer", () => {
    const lines = goldLines({ ...brief, playbook: { playbookId: "PB-021", version: 1, title: "Roaming price inquiry", goldCaseCount: 1, progress: { done: 1, of: 4 } } }, null);
    expect(lines.find((l) => l.key === "playbook")).toMatchObject({ value: "Roaming price inquiry · v1", tag: "1 Gold Case", detail: "Step 1 of 4 done" });
    expect(goldLines(null, null)).toEqual([]);
  });

  it("sorts the busiest routes first and tones errors and slow routes", () => {
    const h = {
      generatedAt: T0, windowSec: 900,
      routes: [
        { method: "GET", route: "/v1/chats", count: 4, errors: 0, p50Ms: 3, p95Ms: 9, maxMs: 12 },
        { method: "POST", route: "/v1/demo/run", count: 9, errors: 1, p50Ms: 300, p95Ms: 400, maxMs: 500 },
      ],
      ai: [{ task: "reply", provider: "mock", calls: 2, failures: 0, p50Ms: 1, p95Ms: 2, tokensIn: 10, tokensOut: 5, costRm: 0 }],
    };
    const t = healthTables(h, 1);
    expect(t.routes.map((r) => r.route)).toEqual(["/v1/demo/run"]);
    expect(t.ai.length).toBe(1);
    expect(routeTone(h.routes[1])).toBe("alert");
    expect(routeTone({ errors: 0, p95Ms: 1500 })).toBe("watch");
    expect(routeTone(h.routes[0])).toBe("ok");
  });
});

describe("Demo Control Center access", () => {
  it("shows the screen only to Simulator sessions with demo.control", () => {
    expect(canControlDemo({ mode: "simulator", world: "telco", permissions: ["demo.control"] })).toBe(true);
    expect(canControlDemo({ mode: "simulator", world: "telco", permissions: [] })).toBe(false);
    expect(canControlDemo({ mode: "simulator", permissions: undefined })).toBe(false);
    expect(canControlDemo({ mode: "production", world: "ewallet", permissions: ["demo.control"] })).toBe(false);
    expect(canControlDemo(null)).toBe(false);
  });
});
