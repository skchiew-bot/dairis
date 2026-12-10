import type { AgentBrief, ApiHealthReport, AssistOffer, ChatSummary, DemoChatState, DemoEvent, DemoEventCategory, DemoRunState, DemoScenarioSet, InteractionChannel, PendingParty, PendingSource } from "@dairis/contracts";
import type { z } from "zod";
import type { Tone } from "../../ui";
import { timeLabel } from "../shared/load";
import { elapsedLabel } from "../monitoring/monitoringView";

/**
 * Display helpers for the Demo Control Center. Every figure and state comes from the API; these only pick labels, tones and order.
 */

type Summary = z.infer<typeof ChatSummary>;

export const CATEGORY_ORDER: DemoEventCategory[] = ["channel", "behaviour", "airis", "agent", "ai", "governance", "system"];
/** The fallback labels for the category filters; the API's set list does not carry them, so they match demo-sets.yaml. */
export const CATEGORY_LABEL: Record<DemoEventCategory, string> = { channel: "Channel", behaviour: "Behaviour", airis: "Airis", agent: "Agent", ai: "AI Calls", governance: "Governance", system: "System" };
/** Pastel tones per category, so the stream reads at a glance. */
export const CATEGORY_TONE: Record<DemoEventCategory, Tone> = { channel: "info", behaviour: "watch", airis: "info", agent: "ok", ai: "neutral", governance: "neutral", system: "neutral" };

export const CHANNEL_LABEL: Record<InteractionChannel, string> = { whatsapp: "WhatsApp", live_chat: "Live Chat", email: "Email" };

/**
 * How the customer view looks on each channel, seen from the customer's side: their own messages on the right in the channel's tint,
 * the company's on the left in white. Email is a mail thread instead of bubbles. Text stays in the text colour on every fill.
 */
export type ChannelLook = { kind: "bubbles" | "mail"; title: string; header: string; surface: string; ownBg: string; otherBg: string };
export const CHANNEL_LOOK: Record<InteractionChannel, ChannelLook> = {
  whatsapp: { kind: "bubbles", title: "WhatsApp", header: "#E3F4EA", surface: "#F3F1EC", ownBg: "#DDF3E4", otherBg: "#FFFFFF" },
  live_chat: { kind: "bubbles", title: "Live Chat Widget", header: "#F2F0FB", surface: "#F7F7FB", ownBg: "#E9E5FA", otherBg: "#FFFFFF" },
  email: { kind: "mail", title: "Email Inbox", header: "#EAF0F8", surface: "#F7F8FB", ownBg: "#FFFFFF", otherBg: "#FFFFFF" },
};

/** Newest first, no repeats, at most `max`: the incoming page (newest first) goes on top of what the screen already shows. */
export function mergeEvents(prev: DemoEvent[], incoming: DemoEvent[], max = 300): DemoEvent[] {
  const seen = new Set<string>();
  const out: DemoEvent[] = [];
  for (const e of [...incoming, ...prev]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out.slice(0, max);
}

/** The events of the categories switched on, and of one chat when a chat filter is set. */
export function filterEvents(events: DemoEvent[], on: ReadonlySet<DemoEventCategory>, chatId: string | null = null): DemoEvent[] {
  return events.filter((e) => on.has(e.category) && (chatId === null || e.chatId === chatId));
}

/** Count per category, for the filter chips. */
export function categoryCounts(events: DemoEvent[]): Record<DemoEventCategory, number> {
  const out = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0])) as Record<DemoEventCategory, number>;
  for (const e of events) out[e.category] += 1;
  return out;
}

/** "a1b2c3d4…": correlation ids are long; the stream shows the start and the full id on hover. */
export const shortId = (id: string | null, n = 8) => (!id ? "" : id.length > n ? `${id.slice(0, n)}…` : id);

/** Keeps the chosen chat while it exists; otherwise the newest open chat, else the newest one. Null when there is none. */
export function pickChat(chats: Summary[], selected: string | null): string | null {
  if (selected && chats.some((c) => c.id === selected)) return selected;
  const byNewest = [...chats].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (byNewest.find((c) => c.section !== "ended") ?? byNewest[0])?.id ?? null;
}

/** The picker order: open chats first, then by arrival. */
export function pickerChats(chats: Summary[]): Summary[] {
  return [...chats].sort((a, b) => Number(a.section === "ended") - Number(b.section === "ended") || a.createdAt.localeCompare(b.createdAt));
}

/** "Scenario B · Live Chat · Run 3 · Started 10:02 am", or the scripted run before any set. */
export function runLabel(run: DemoRunState | null, sets: DemoScenarioSet[]): string {
  if (!run?.setId) return "Scripted Run · No Set Started";
  const title = sets.find((s) => s.id === run.setId)?.title ?? run.setId;
  return `${title} · Run ${run.run}${run.startedAt ? ` · Started ${timeLabel(run.startedAt)}` : ""}`;
}

const PARTY: Record<PendingParty, string> = { agent: "Agent", customer: "Customer", internal: "Internal Team", external: "External Party" };
const SOURCE: Record<PendingSource, string> = { rule: "Last-Message Rule", agent: "Set by the Agent", airis: "Detected by Airis" };
const secondsLeft = (iso: string | null, now: number) => (iso ? Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000)) : 0);
const since = (iso: string | null, now: number) => (iso ? `Since ${timeLabel(iso)} · ${elapsedLabel(Math.max(0, Math.floor((now - Date.parse(iso)) / 1000)))}` : "");

export type StateRow = { key: string; label: string; value: string; detail: string; tone: Tone; blink?: boolean };

/** The Agent and Conversation State panel, one row per state the API reports. */
export function stateRows(s: DemoChatState, now: number): StateRow[] {
  const rows: StateRow[] = [];
  const focus = s.focus[0];
  rows.push(focus ? { key: "focus", label: "Focus Now", value: s.focus.map((f) => f.personName).join(", "), detail: since(focus.since, now), tone: "ok" } : { key: "focus", label: "Focus Now", value: "Not in Focus", detail: "No one has this chat open in the Workbench", tone: "neutral" });
  const pause = secondsLeft(s.sendPausedUntil, now);
  rows.push(pause > 0 ? { key: "cooldown", label: "Send Cooldown", value: `${pause} s Left`, detail: `Until ${timeLabel(s.sendPausedUntil)}`, tone: "info" } : { key: "cooldown", label: "Send Cooldown", value: "Ready", detail: s.channel === "email" ? "Email has no cooldown" : "Send is on", tone: "ok" });
  if (s.pendingParty) {
    const tone: Tone = s.pendingParty === "agent" ? "watch" : s.pendingParty === "customer" ? "neutral" : "info";
    const source = s.pendingSource ? SOURCE[s.pendingSource] : "";
    rows.push({ key: "pending", label: "Pending Party", value: `Waiting on ${PARTY[s.pendingParty]}`, detail: [source, s.pendingNote ?? "", since(s.pendingSince, now)].filter(Boolean).join(" · "), tone });
  } else rows.push({ key: "pending", label: "Pending Party", value: s.sectionLabel || "None", detail: s.section === "warm" ? "Waiting for a free slot" : "", tone: "neutral" });
  const settling = secondsLeft(s.burstSettlesAt, now);
  rows.push(s.burstCount > 0 ? { key: "burst", label: "Customer Burst", value: `${s.burstCount} Messages`, detail: settling > 0 ? `Still writing · settles in ${settling} s` : "Settled", tone: settling > 0 ? "watch" : "info" } : { key: "burst", label: "Customer Burst", value: "None", detail: s.channel === "email" ? "Email has no burst note" : "", tone: "neutral" });
  if (s.struggleLevel === "help") rows.push({ key: "struggle", label: "Struggle Level", value: "Needs Help", detail: [s.struggleCause ?? "", since(s.struggleSince, now)].filter(Boolean).join(" · "), tone: "critical", blink: true });
  else if (s.struggleLevel === "watch") rows.push({ key: "struggle", label: "Struggle Level", value: "Watch", detail: [s.struggleCause ?? "", since(s.struggleSince, now)].filter(Boolean).join(" · "), tone: "watch" });
  else rows.push({ key: "struggle", label: "Struggle Level", value: s.struggleLevel === "none" ? "No Concern" : "Not Tracked", detail: s.struggleLevel === null ? "Tracking is off or the chat is not open" : "", tone: s.struggleLevel === "none" ? "ok" : "neutral" });
  const a = s.assist;
  rows.push(a ? { key: "assist", label: "Assist Offer", value: "Offered", detail: a.goldCase?.title ?? a.playbook?.title ?? a.article?.title ?? "Help offered", tone: "info" } : { key: "assist", label: "Assist Offer", value: "None", detail: "Airis offers help when the struggle level rises", tone: "neutral" });
  return rows;
}

/** "85 ms", "1.2 s". Empty when there is no latency. */
export function msLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export type GoldLine = { key: string; label: string; value: string; detail: string; tone: Tone; tag?: string; steps?: string[] };

/**
 * Gold Case Recommendations: the help Airis offered when the struggle level rose, then the selected chat's Agent Brief (now,
 * classification, the playbook with its linked Gold Cases, the article, next). Empty when the API sent neither.
 */
export function goldLines(brief: AgentBrief | null | undefined, assist: AssistOffer | null | undefined): GoldLine[] {
  const out: GoldLine[] = [];
  if (assist?.goldCase) {
    const r = assist.goldCase.relevance;
    out.push({ key: "assist-gold", label: "Gold Case Offered", value: `${assist.goldCase.id} · ${assist.goldCase.title}`, detail: [assist.why, ...r.reasons].filter(Boolean).join(" · "), tone: "ok", tag: `Relevance ${Math.round(r.score * 100)}%`, steps: assist.steps });
  } else if (assist) {
    out.push({ key: "assist", label: "Help Offered", value: assist.playbook?.title ?? assist.article?.title ?? "Guidance", detail: assist.why, tone: "info", steps: assist.steps });
  }
  if (!brief) return out;
  out.push({ key: "now", label: "Now", value: brief.now, detail: brief.soFar.length ? `So far: ${brief.soFar.join(", ")}` : "", tone: "neutral" });
  if (brief.classification) {
    const strong = brief.classification.strength === "strong";
    out.push({ key: "class", label: "Classification", value: brief.classification.label, detail: brief.classification.basis ?? "", tone: strong ? "ok" : "watch", tag: strong ? "Strong Match" : "Weak Match" });
  }
  if (brief.goldCase && brief.goldCase.id !== assist?.goldCase?.id) {
    const r = brief.goldCase.relevance;
    out.push({ key: "gold", label: "Most Relevant Gold Case", value: `${brief.goldCase.id} · ${brief.goldCase.title}`, detail: r.reasons.join(" · "), tone: "ok", tag: `Relevance ${Math.round(r.score * 100)}%` });
  }
  if (brief.playbook) {
    const n = brief.playbook.goldCaseCount;
    out.push({ key: "playbook", label: "Recommended Playbook", value: `${brief.playbook.title} · v${brief.playbook.version}`, detail: `Step ${brief.playbook.progress.done} of ${brief.playbook.progress.of} done`, tone: "info", tag: `${n} Gold Case${n === 1 ? "" : "s"}` });
  }
  if (brief.article) out.push({ key: "article", label: "Recommended Article", value: `${brief.article.id} · ${brief.article.title}`, detail: `Version ${brief.article.version}`, tone: "neutral" });
  if (brief.next) out.push({ key: "next", label: "Next", value: brief.next.text, detail: "", tone: "info", tag: brief.next.source === "playbook" ? "From the Playbook" : "From Airis" });
  return out;
}

/** The busiest routes first, then the AI tasks by calls; at most `max` of each. */
export function healthTables(h: ApiHealthReport, max = 8): { routes: ApiHealthReport["routes"]; ai: ApiHealthReport["ai"] } {
  const routes = [...h.routes].sort((a, b) => b.count - a.count || a.route.localeCompare(b.route)).slice(0, max);
  const ai = [...h.ai].sort((a, b) => b.calls - a.calls || a.task.localeCompare(b.task)).slice(0, max);
  return { routes, ai };
}

/** A route's tone: any error is alert, p95 over a second is watch, else ok. */
export const routeTone = (r: { errors: number; p95Ms: number }): Tone => (r.errors > 0 ? "alert" : r.p95Ms > 1000 ? "watch" : "ok");

/** The nav pill and the screen: Simulator sessions of people with demo.control. The API checks the same on every demo route. */
export const canControlDemo = (s: { mode: string; world?: string; permissions?: string[] } | null | undefined): boolean =>
  !!s && s.mode === "simulator" && s.world !== "ewallet" && (s.permissions ?? []).includes("demo.control");
