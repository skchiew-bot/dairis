import { createContext, useContext } from "react";
import type { GoldWorldInfo } from "@dairis/contracts";

/**
 * The world the Gold Cases screen serves (GET /v1/gold-cases/world). In Live the API gives Sutera Pay's captions; in the Simulator they are null
 * and each page keeps its own words. No copy is decided here.
 */
export const GoldWorldContext = createContext<GoldWorldInfo | null>(null);
export const useGoldWorld = () => useContext(GoldWorldContext);

/** The policy line on a Live Gold Case or Playbook page ("Sutera Pay policy · Fictional, for the demo"). Nothing in the Simulator. */
export function PolicyCaption() {
  const w = useGoldWorld();
  return w?.policyCaption ? <span className="caption" data-testid="gold-policy-caption">{w.policyCaption}</span> : null;
}
