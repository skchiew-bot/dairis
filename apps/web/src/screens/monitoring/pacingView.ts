/**
 * Cooldown Effectiveness (docs/behavioral-intelligence.md 5.3): did agents use the cooldown to attend to other customers?
 * Every figure is the API's (MonitoringOverview.pacing and AgentActivity.pacing); these helpers only choose the words.
 */
import type { AgentActivity, PacingFigures } from "@dairis/contracts";
import { durationWords } from "./monitoringView";

export type PacingTile = { key: string; label: string; value: string; note: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const ratePercent = (r: number): string => `${Math.round(Math.max(0, Math.min(1, r)) * 100)}%`;

/** "2 min 10 s to 40 s"; "–" when no pause had another customer waiting. */
export function otherWaitLabel(p: Pick<PacingFigures, "avgOtherWaitAtStartSec" | "avgOtherWaitAtEndSec">): string {
  if (p.avgOtherWaitAtStartSec === 0 && p.avgOtherWaitAtEndSec === 0) return "–";
  return `${durationWords(p.avgOtherWaitAtStartSec)} to ${durationWords(p.avgOtherWaitAtEndSec)}`;
}

/** The block's tiles, or null when there were no cooldowns yet (the block then says so in one line). */
export function pacingTiles(p: PacingFigures): PacingTile[] | null {
  if (p.pauses === 0) return null;
  const waited = !(p.avgOtherWaitAtStartSec === 0 && p.avgOtherWaitAtEndSec === 0);
  return [
    { key: "pauses", label: "Cooldowns", value: String(p.pauses), note: "Send paused after a reply" },
    { key: "redirected", label: "Used for Other Chats", value: ratePercent(p.redirectRate), note: `${p.redirected} of ${plural(p.pauses, "cooldown", "cooldowns")} · Another chat opened` },
    { key: "servedOther", label: "Served Other Customers", value: String(p.servedOther), note: "A waiting customer got a reply meanwhile" },
    { key: "otherWait", label: "Other Customers' Wait", value: otherWaitLabel(p), note: waited ? "Longest wait at the start, then the end · Average" : "No other customer was waiting" },
    { key: "overrides", label: "Overrides", value: String(p.overrides), note: "Sent during the cooldown with a reason" },
    { key: "essential", label: "Essential Bypasses", value: String(p.essentialBypasses), note: "Payment, legal text, a link or a document" },
  ];
}

/** Agents with at least one cooldown, override or bypass today, most cooldowns first. */
export function pacingAgents(agents: AgentActivity[]): AgentActivity[] {
  return agents
    .filter((a) => a.pacing.pauses > 0 || a.pacing.overrides > 0 || a.pacing.essentialBypasses > 0)
    .sort((a, b) => b.pacing.pauses - a.pacing.pauses || a.name.localeCompare(b.name));
}
