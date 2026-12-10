/**
 * Savings from Airis advice on the WhatsApp Cost tab (docs/behavioral-intelligence.md 5.7). Confirmed avoidance and estimated
 * opportunity are shown side by side and never added together. Every figure is the API's.
 *
 * The overview carries `savings` (SavingsSplit) once the contract adds it to WaOverview; zod drops fields a contract does not
 * name, so until then this reads null and the tab says the figures are not available yet.
 */
import { SavingsSplit } from "@dairis/contracts";
import { formatCount, formatRm, formatSen } from "./waFormat";

export type SavingsSide = { label: string; value: string; messages: string; note: string };
export type SavingsView = { confirmed: SavingsSide; estimated: SavingsSide; caption: string };

export function savingsOf(overview: unknown): SavingsSplit | null {
  if (!overview || typeof overview !== "object") return null;
  const r = SavingsSplit.safeParse((overview as { savings?: unknown }).savings);
  return r.success ? r.data : null;
}

const messages = (n: number, what: string) => `${formatCount(n)} ${n === 1 ? "message" : "messages"} ${what}`;

export function savingsView(s: SavingsSplit): SavingsView {
  return {
    confirmed: { label: "Confirmed Avoidance", value: formatRm(s.confirmedRm), messages: messages(s.confirmedMessages, "not sent"), note: "The agent took Airis advice, so these did not go out." },
    estimated: { label: "Estimated Opportunity", value: formatRm(s.estimatedRm), messages: messages(s.estimatedMessages, "sent as written"), note: "Avoidable messages that still went out. An estimate, not a saving." },
    caption: `Shown side by side, never added · Rate ${formatSen(s.ratePerMessageRm)} per service message · ${formatCount(s.freePerNumberPerMonth)} free per business number each month`,
  };
}
