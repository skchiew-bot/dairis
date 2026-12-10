import type { SettingsHistory } from "@dairis/contracts";
import { whenLabel } from "../shared/load";

/** The Settings card each history area belongs to, in Title Case. An area not listed shows as it is. Display only. */
const AREA_LABELS: Record<string, string> = {
  "chat-timing": "Chat Timing",
  activity: "Agent Activity",
  "reply-consolidation": "Message Optimization",
  pacing: "Conversation Pacing",
  validation: "Response Validation",
  whatsapp_rates: "WhatsApp Rates",
  "whatsapp-rates": "WhatsApp Rates",
  display: "Display",
};

/** "agentWaitAlertMin" reads "Agent wait alert min": the stored key in sentence case. */
export function keyLabel(key: string): string {
  const words = key.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** true reads On, false Off, a list or object its JSON, nothing a dash. */
export function valueLabel(v: unknown): string {
  if (v === true) return "On";
  if (v === false) return "Off";
  if (v === null || v === undefined || v === "") return "-";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export interface HistoryRow {
  id: string;
  when: string;
  who: string;
  area: string;
  /** One line per changed key: "Agent wait alert min: 2 → 1". */
  lines: string[];
  correlationId: string | null;
}

/** The history as rows, newest first as the API gives it, at most `max`. */
export function historyRows(h: SettingsHistory, max = 20): HistoryRow[] {
  return h.changes.slice(0, max).map((c) => {
    const before = (c.before && typeof c.before === "object" ? c.before : {}) as Record<string, unknown>;
    const after = (c.after && typeof c.after === "object" ? c.after : {}) as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return {
      id: c.id,
      when: whenLabel(c.at),
      who: c.actorName || c.actor,
      area: AREA_LABELS[c.area] ?? c.area,
      lines: keys.map((k) => `${keyLabel(k)}: ${valueLabel(before[k])} → ${valueLabel(after[k])}`),
      correlationId: c.correlationId,
    };
  });
}
