/**
 * Proactive assistance (docs/behavioral-intelligence.md 5.8): help Airis offered without being asked (ChatDetail.assist). The API
 * picks the Gold Case, playbook, article and steps; these helpers only decide which feedback is still to send and how it reads.
 */
import type { AssistOffer } from "@dairis/contracts";
import { relevanceView, type RelevanceView } from "../goldcases/goldView";

export type AssistAction = "opened" | "used" | "dismissed";

/** Each action is sent once per offer: opening the Gold Case and then the playbook is one "opened". */
export const feedbackKey = (offerId: string, action: AssistAction) => `${offerId}:${action}`;
export function shouldSendFeedback(sent: ReadonlySet<string>, offerId: string, action: AssistAction): boolean {
  return !sent.has(feedbackKey(offerId, action));
}

export type AssistOfferView = {
  offerId: string;
  why: string;
  goldCase: { id: string; title: string; relevance: RelevanceView } | null;
  playbook: { id: string; title: string; version: string } | null;
  article: { id: string; title: string } | null;
  steps: string[];
  /** "From the playbook" or "From the Gold Case": where the steps came from. */
  stepsFrom: string | null;
};

export function assistView(a: AssistOffer): AssistOfferView {
  const rel = a.goldCase ? relevanceView(a.goldCase.relevance) : null;
  return {
    offerId: a.offerId,
    why: a.why,
    goldCase: a.goldCase && rel ? { id: a.goldCase.id, title: a.goldCase.title, relevance: rel } : null,
    playbook: a.playbook ? { id: a.playbook.id, title: a.playbook.title, version: `Version ${a.playbook.version}` } : null,
    article: a.article,
    steps: a.steps,
    stepsFrom: a.steps.length === 0 ? null : a.playbook ? "From the approved playbook" : a.goldCase ? "From the Gold Case's handling" : null,
  };
}

/** "2 of 5 steps done" for the checklist (the ticks are the agent's own, kept on this screen only). */
export const stepsDone = (done: number, of: number): string => `${done} of ${of} ${of === 1 ? "step" : "steps"} done`;
