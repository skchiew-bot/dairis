import type { World } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { header, liveOf, shownOf, versionsOf, type Header, type Ver } from "./store.js";

export interface GoldInfo {
  header: Header;
  versions: Ver[];
  /** The live version, else the newest. */
  shown: Ver;
  live: Ver | undefined;
}

/** A Gold Case of this world, or undefined (unknown, or of the other world). */
export function goldInfo(ctx: AppContext, id: string, world: World): GoldInfo | undefined {
  const h = header(ctx, "gold_case", id, world);
  if (!h) return undefined;
  const versions = versionsOf(ctx, "gold_case", id);
  return { header: h, versions, shown: shownOf(h, versions), live: liveOf(h, versions) };
}

export const SOURCE_TYPE_LABEL = { resolved_case: "Resolved Case", qa_interaction: "QA Reviewed Interaction", authored_example: "Authored Example" } as const;

/** "Real Resolved Case · DEMO-102977", "Real QA Reviewed Call · EV-88067" or the worked-example line. */
export function sourceLabelOf(sourceType: Header["sourceType"], sourceRef: string | null): string {
  if (sourceType === "resolved_case") return `Real Resolved Case · ${sourceRef}`;
  if (sourceType === "qa_interaction") return `Real QA Reviewed Call · ${sourceRef}`;
  return "Worked Example · Authored, Not a Real Customer Outcome";
}
