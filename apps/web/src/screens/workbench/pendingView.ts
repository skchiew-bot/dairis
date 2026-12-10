/**
 * Pending party (docs/behavioral-intelligence.md section 5.4): who the chat waits on now. The API decides the party (`waitingOn`),
 * how it was decided (`waitingSource`) and who is being waited on (`waitingNote`). These helpers only choose words and colours.
 */
import type { PendingParty, PendingSource } from "@dairis/contracts";
import { timeLabel } from "../shared/load";

export type Party = PendingParty;
export const PARTIES: Party[] = ["agent", "customer", "internal", "external"];

/** The control's face and the menu items, Title Case. */
export const PARTY_LABEL: Record<Party, string> = {
  agent: "Waiting for Agent",
  customer: "Waiting for Customer",
  internal: "Waiting for Internal Team",
  external: "Waiting for External Party",
};

/** One line under each menu item, sentence case. */
export const PARTY_HINT: Record<Party, string> = {
  agent: "You owe the next reply",
  customer: "The customer will come back to you",
  internal: "Another team is looking into it",
  external: "A courier, bank, technician or partner",
};

/** Only a dependency names who is being waited on. */
export const takesNote = (p: Party): boolean => p === "internal" || p === "external";
export const NOTE_MAX = 80;

/** One click on the control's face swaps agent and customer; a dependency goes back to the agent (the answer came in). */
export const QUICK_SWITCH: Record<Party, Party> = { agent: "customer", customer: "agent", internal: "agent", external: "agent" };

/**
 * Colours by party, matching the turn arrow and Agent Monitoring's wait colours (EFFORT_COLOUR: internal #A8481A, external #C2549A).
 * Agent is filled brand purple; customer is pale grey; the two dependencies are pastel with their monitoring colour as the line.
 */
export const PARTY_STYLE: Record<Party, { bg: string; ink: string; line: string; circle: string; glyph: string }> = {
  agent: { bg: "#5D3FD3", ink: "#FFFFFF", line: "#5D3FD3", circle: "#E6E0FA", glyph: "#5D3FD3" },
  customer: { bg: "#E3E3E8", ink: "#58595B", line: "#C9C9D1", circle: "#E3E3E8", glyph: "#58595B" },
  internal: { bg: "#FBEBE1", ink: "#7A3412", line: "#A8481A", circle: "#FBEBE1", glyph: "#A8481A" },
  external: { bg: "#FBEAF4", ink: "#8A2E68", line: "#C2549A", circle: "#FBEAF4", glyph: "#C2549A" },
};

/** The note the agent typed, trimmed and cut to the API's limit. Empty means no note. */
export const cleanNote = (text: string): string => text.trim().replace(/\s+/g, " ").slice(0, NOTE_MAX);

/** The request body for POST /v1/chats/{id}/waiting. A note goes only with a dependency, and only when there is one. */
export function waitingBody(party: Party, note?: string): { waitingOn: Party; note?: string } {
  const n = note === undefined ? "" : cleanNote(note);
  return takesNote(party) && n ? { waitingOn: party, note: n } : { waitingOn: party };
}

type Wait = { waitingOn: Party | null; waitingSource: PendingSource | null; waitingSetAt: string | null; waitingNote: string | null };

/**
 * The caption beside the composer buttons, sentence case:
 * "Set by you at 9:32 am · Until the next message", "Set by you at 9:32 am · Billing team · Until the next message",
 * "Detected by Airis · Billing team · Until the next message". Nothing while the last-message rule decides.
 * An older API sends waitingSetAt without waitingSource: that is the agent's own setting.
 */
export function pendingCaption(w: Wait): string | null {
  if (!w.waitingOn) return null;
  const source: PendingSource | null = w.waitingSource ?? (w.waitingSetAt ? "agent" : null);
  if (source === null || source === "rule") return null;
  const note = takesNote(w.waitingOn) && w.waitingNote ? w.waitingNote : null;
  const who = source === "airis" ? "Detected by Airis" : w.waitingSetAt ? `Set by you at ${timeLabel(w.waitingSetAt)}` : "Set by you";
  return [who, note, "Until the next message"].filter(Boolean).join(" · ");
}

/** The inbox arrow's accessible name: "Waiting on you", "Waiting on customer · Set by agent", "Waiting on an internal team · Billing team · Detected by Airis". */
export const TURN_LABEL: Record<Party, string> = { agent: "Waiting on you", customer: "Waiting on customer", internal: "Waiting on an internal team", external: "Waiting on an external party" };
export function turnLabel(party: Party, opts: { setByAgent?: boolean; source?: PendingSource | null; note?: string | null } = {}): string {
  const note = takesNote(party) && opts.note ? ` · ${opts.note}` : "";
  const by = opts.source === "airis" ? " · Detected by Airis" : opts.setByAgent || opts.source === "agent" ? " · Set by agent" : "";
  return TURN_LABEL[party] + note + by;
}

/** The short line on an inbox row for a dependency: "Internal team · Billing team". Null for agent and customer. */
export function dependencyLine(party: Party | null, note: string | null): string | null {
  if (party !== "internal" && party !== "external") return null;
  const who = party === "internal" ? "Internal team" : "External party";
  return note ? `${who} · ${note}` : who;
}

/** The m:ss under the face is "waiting on you" only; a dependency counts its own time on the line that names it (dependencyClock). */
export const showsWaitTimer = (party: Party | null): boolean => party === "agent";
export const isDependency = (party: Party | null): party is "internal" | "external" => party === "internal" || party === "external";
