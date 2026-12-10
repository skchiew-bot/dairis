/**
 * Airis Help Offers (docs/behavioral-intelligence.md 5.8): how often Airis offered help when an agent's struggle level rose, and what
 * the agent did with it. Every figure is the API's (MonitoringOverview.assist); these helpers only choose the words.
 */
import type { AssistFigures } from "@dairis/contracts";
import { ratePercent } from "./pacingView";

export type AssistTile = { key: keyof AssistFigures; label: string; value: string; note: string };

/** The block's tiles, or null when Airis made no offer today (the block then says so in one line). */
export function assistTiles(f: AssistFigures): AssistTile[] | null {
  if (f.offered === 0) return null;
  const of = (n: number) => `${ratePercent(n / f.offered)} of offers`;
  return [
    { key: "offered", label: "Offered", value: String(f.offered), note: "When a struggle level rose" },
    { key: "opened", label: "Opened", value: String(f.opened), note: of(f.opened) },
    { key: "used", label: "Used", value: String(f.used), note: of(f.used) },
    { key: "dismissed", label: "Dismissed", value: String(f.dismissed), note: of(f.dismissed) },
  ];
}
