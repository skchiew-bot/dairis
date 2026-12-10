import type { z } from "zod";
import type { GoldComparison, GoldCaseSource, GoldCaseStatus, GoldVersionView, PlaybookStep, GoldCaseRelevance } from "@dairis/contracts";
import { GoldCaseRelevance as GoldCaseRelevanceSchema } from "@dairis/contracts";
import type { Tone } from "../../ui";

/** Presentation only. Statuses, hints and similarity all come from the API; this turns them into words and tones. */

export type PillSpec = { label: string; tone: Tone };

/** Library status pills. An approved item with a newer version waiting also shows Revision Pending; a suspended playbook shows Suspended. */
export function statusPills(status: GoldCaseStatus, revisionPending = false, suspended = false): PillSpec[] {
  const out: PillSpec[] = [];
  if (status === "approved") out.push(suspended ? { label: "Suspended", tone: "alert" } : { label: "Approved", tone: "ok" });
  else if (status === "pending_review") out.push({ label: "Pending Review", tone: "watch" });
  else if (status === "returned") out.push({ label: "Returned", tone: "alert" });
  else out.push({ label: "Withdrawn", tone: "neutral" });
  if (revisionPending && status === "approved") out.push({ label: "Revision Pending", tone: "info" });
  return out;
}

export const VERSION_LABEL: Record<GoldVersionView["status"], PillSpec> = {
  pending_review: { label: "Pending Review", tone: "watch" },
  approved: { label: "Approved", tone: "ok" },
  returned: { label: "Returned", tone: "alert" },
  superseded: { label: "Superseded", tone: "neutral" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
};

/** The two chips that must never be confused: real cases are solid with a check, authored examples are dashed with a pencil. */
export function sourceChip(type: GoldCaseSource): { label: string; real: boolean } {
  if (type === "resolved_case") return { label: "Real Case · Resolved", real: true };
  if (type === "qa_interaction") return { label: "Real Case · QA Reviewed", real: true };
  return { label: "Authored Example", real: false };
}

export const SOURCE_TYPE_OPTIONS: { value: GoldCaseSource; label: string }[] = [
  { value: "resolved_case", label: "Resolved Case" },
  { value: "qa_interaction", label: "QA Reviewed Interaction" },
  { value: "authored_example", label: "Authored Example" },
];
export const STATUS_OPTIONS: { value: GoldCaseStatus; label: string }[] = [
  { value: "pending_review", label: "Pending Review" },
  { value: "approved", label: "Approved" },
  { value: "returned", label: "Returned" },
  { value: "withdrawn", label: "Withdrawn" },
];

export const pctLabel = (n: number) => `${Math.round(n * 100)}% Similar`;

/** "Possible Duplicate · 62% Similar" or "Same Scenario · Check the Handling Agrees". */
export function comparisonHint(c: Pick<z.infer<typeof GoldComparison>, "hint" | "similarity">): { text: string; tone: Tone } | null {
  if (c.hint === "possible_duplicate") return { text: `Possible Duplicate · ${pctLabel(c.similarity)}`, tone: "watch" };
  if (c.hint === "same_scenario") return { text: "Same Scenario · Check the Handling Agrees", tone: "info" };
  return null;
}

export type FieldChange = { field: "title" | "recommendedHandling" | "appliesWhen" | "exampleContent" | "teamScope" | "reviewerNotes" | "category" | "scenario"; label: string };

/** Which fields of the pending version differ from the live one. A first version has no live version, so nothing is marked. */
export function changedFields(live: GoldVersionView | null, pending: GoldVersionView | null): FieldChange[] {
  if (!live || !pending) return [];
  const a = live.content, b = pending.content;
  const out: FieldChange[] = [];
  if (a.title !== b.title) out.push({ field: "title", label: "Title" });
  if (live.categoryLabel !== pending.categoryLabel) out.push({ field: "category", label: "Category" });
  if (live.scenarioLabel !== pending.scenarioLabel) out.push({ field: "scenario", label: "Scenario" });
  if (a.recommendedHandling !== b.recommendedHandling) out.push({ field: "recommendedHandling", label: "Recommended Handling" });
  if (a.appliesWhen !== b.appliesWhen) out.push({ field: "appliesWhen", label: "When It Applies" });
  if ((a.exampleContent ?? "") !== (b.exampleContent ?? "")) out.push({ field: "exampleContent", label: "Example" });
  if (a.teamScope.join("|") !== b.teamScope.join("|")) out.push({ field: "teamScope", label: "Team Scope" });
  if ((a.reviewerNotes ?? "") !== (b.reviewerNotes ?? "")) out.push({ field: "reviewerNotes", label: "Reviewer Notes" });
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-07T10:20:00Z" reads as "7 Dec 2026". Anything else is shown as given. */
export function dateLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso;
}

export const SIGNAL_OPTIONS = [
  { kind: "agent_confirms", label: "The Agent Confirms It" },
  { kind: "customer_said", label: "Customer Says One of These" },
  { kind: "agent_said", label: "Agent Says One of These" },
  { kind: "identity_verified", label: "Identity Is Verified" },
  { kind: "case_opened", label: "A Case Is Opened" },
] as const;

export const stepKindLabel = (s: Pick<PlaybookStep, "kind">) => (s.kind === "decision" ? "Decision" : "Step");

// ---------- Gold Case relevance and outdated protection (docs/behavioral-intelligence.md 5.9) ----------

export type RelevanceView = { score: string; tone: Tone; reasons: string[]; version: string; reviewDue: boolean; reviewNote: string | null };

/**
 * How relevant a Gold Case is to this chat, as the API scored it: "Relevance 82%", the reasons (sentence case, as sent), the version,
 * and Review Due when the API marks it not current (past its review date, withdrawn or superseded).
 */
export function relevanceView(r: GoldCaseRelevance | null | undefined): RelevanceView | null {
  if (!r) return null;
  const pct = Math.round(Math.max(0, Math.min(1, r.score)) * 100);
  return {
    score: `Relevance ${pct}%`,
    tone: pct >= 75 ? "ok" : pct >= 50 ? "info" : "neutral",
    reasons: r.reasons,
    version: `Version ${r.version}`,
    reviewDue: !r.current,
    reviewNote: !r.current && r.reviewBy ? `Review by ${dateLabel(r.reviewBy)}` : null,
  };
}

/**
 * The relevance the API attached to a Gold Case row, read with the contract schema. A list item carries one only once the contract
 * gives it the field; until then this is null and nothing extra shows.
 */
export function relevanceOf(item: object): GoldCaseRelevance | null {
  const raw = (item as { relevance?: unknown }).relevance;
  const parsed = GoldCaseRelevanceSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * A library row: the API marks a case Review Due when its live version is past its review date (reviewDue, reviewBy on the summary).
 * Relevance to a chat is not part of a library row; when a row carries one anyway, that view wins.
 */
export function libraryReviewView(item: { reviewDue?: boolean; reviewBy?: string | null }): RelevanceView | null {
  const scored = relevanceView(relevanceOf(item));
  if (scored) return scored;
  if (!item.reviewDue) return null;
  return { score: "", tone: "neutral", reasons: [], version: "", reviewDue: true, reviewNote: item.reviewBy ? `Review by ${dateLabel(item.reviewBy)}` : null };
}

export const FIXED = {
  submit: "A high QA score does not publish a Gold Case. A different authorised reviewer must approve it.",
  playbook: "Approval publishes agent guidance only. It does not authorise automated execution.",
  stp: "STP Candidate · Not Automated",
};
