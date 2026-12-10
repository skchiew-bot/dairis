import { GoldCaseContent, GoldCaseDetail, GoldCaseList, GoldCaseSummary, GoldVersionView, type GoldCaseSubmission, type GoldWriteResponse } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { historyOf } from "./history.js";
import { goldInfo, SOURCE_TYPE_LABEL, type GoldInfo } from "./lookup.js";
import { nameOf, reviewerFor, type Person } from "./people.js";
import { citing } from "./playbooks.js";
import { blockedBody, scanIdentifiers } from "./scan.js";
import { DUPLICATE_AT, similarity } from "./similarity.js";
import { prefill } from "./sources.js";
import { canon, headers, insertHeader, insertVersion, latestOf, nextId, pendingOf, refreshHeader, type Ver } from "./store.js";
import { labels, validateScope } from "./taxonomy.js";
import { isPastReview, reviewByOf } from "./relevance.js";

type Stored = Omit<GoldCaseContent, "identifiersRemoved">;

export const allGold = (ctx: AppContext): GoldInfo[] => headers(ctx, "gold_case").map((h) => goldInfo(ctx, h.id)!);

export function mustGold(ctx: AppContext, id: string): GoldInfo {
  const g = goldInfo(ctx, id);
  if (!g) throw new HttpError(404, `Gold Case ${id} not found`);
  return g;
}

export function versionView(ctx: AppContext, v: Ver) {
  const c = v.content as Stored;
  return GoldVersionView.parse({
    version: v.version,
    status: v.status,
    content: c,
    ...labels(ctx, c.categoryId, c.scenarioId),
    highlightedTurns: v.extra.highlightedTurns ?? [],
    evidence: v.extra.evidence ?? { qaScore: null, maxScore: null, reviewerNotes: null },
    submittedBy: nameOf(ctx, v.submittedBy),
    submittedAt: v.submittedAt,
    assignedReviewer: nameOf(ctx, v.assignedReviewer),
    decidedBy: v.decidedBy ? nameOf(ctx, v.decidedBy) : null,
    decidedAt: v.decidedAt,
    decisionNote: v.decisionNote,
  });
}

export function summary(ctx: AppContext, g: GoldInfo, now = new Date()): GoldCaseSummary {
  const c = g.shown.content as Stored;
  const pending = pendingOf(g.versions);
  const decided = [...g.versions].reverse().find((v) => v.decidedAt);
  const reviewBy = g.live ? reviewByOf(ctx, g.live.decidedAt) : null;
  return GoldCaseSummary.parse({
    id: g.header.id,
    title: c.title,
    categoryId: c.categoryId,
    ...labels(ctx, c.categoryId, c.scenarioId),
    scenarioId: c.scenarioId,
    sourceType: g.header.sourceType,
    sourceTypeLabel: SOURCE_TYPE_LABEL[g.header.sourceType!],
    sourceRef: g.header.sourceRef,
    status: g.header.status,
    revisionPending: g.header.liveVersion != null && !!pending,
    submittedBy: nameOf(ctx, g.shown.submittedBy),
    approvedBy: g.live?.decidedBy ? nameOf(ctx, g.live.decidedBy) : null,
    lastApprovedAt: g.live?.decidedAt ?? null,
    reviewNotes: decided?.decisionNote ?? null,
    teamScope: c.teamScope,
    liveVersion: g.header.liveVersion,
    latestVersion: latestOf(g.versions).version,
    playbookCount: citing(ctx, g.header.id).filter((p) => p.header.status === "approved").length,
    reviewBy,
    reviewDue: isPastReview(reviewBy, now),
  });
}

export interface GoldQuery {
  q?: string;
  categoryId?: string;
  sourceType?: string;
  status?: string;
}

/** Pending first, then approved (newest approval first), then the rest. */
export function listGold(ctx: AppContext, q: GoldQuery, now = new Date()) {
  const needle = q.q?.trim().toLowerCase();
  const rows = allGold(ctx).filter((g) => {
    const c = g.shown.content as Stored;
    if (q.categoryId && c.categoryId !== q.categoryId) return false;
    if (q.sourceType && g.header.sourceType !== q.sourceType) return false;
    if (q.status && g.header.status !== q.status) return false;
    return !needle || [g.header.id, c.title, c.recommendedHandling, c.appliesWhen].some((t) => t.toLowerCase().includes(needle));
  });
  const rank = (g: GoldInfo) => (g.header.status === "pending_review" ? 0 : g.header.status === "approved" ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? (b.live?.decidedAt ?? "").localeCompare(a.live?.decidedAt ?? "") : 0) || a.header.id.localeCompare(b.header.id));
  const items = rows.map((g) => summary(ctx, g, now));
  return GoldCaseList.parse({ total: items.length, items });
}

export function detail(ctx: AppContext, g: GoldInfo, now = new Date()) {
  const own = (pendingOf(g.versions) ?? g.shown).content as Stored;
  const ownText = `${own.recommendedHandling} ${own.appliesWhen}`;
  const sameCategory = allGold(ctx)
    .filter((o) => o.header.id !== g.header.id && o.live && (o.live.content as Stored).categoryId === own.categoryId)
    .map((o) => {
      const c = o.live!.content as Stored;
      const sim = similarity(ownText, `${c.recommendedHandling} ${c.appliesWhen}`);
      return { id: o.header.id, title: c.title, scenarioLabel: labels(ctx, c.categoryId, c.scenarioId).scenarioLabel, sourceType: o.header.sourceType, recommendedHandling: c.recommendedHandling, appliesWhen: c.appliesWhen, similarity: sim, hint: sim >= DUPLICATE_AT ? "possible_duplicate" : c.scenarioId === own.scenarioId ? "same_scenario" : null };
    })
    .sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id));
  const pending = pendingOf(g.versions);
  return GoldCaseDetail.parse({
    ...summary(ctx, g, now),
    live: g.live ? versionView(ctx, g.live) : null,
    pending: pending ? versionView(ctx, pending) : null,
    versions: g.versions.map((v) => versionView(ctx, v)),
    sameCategory,
    history: historyOf(ctx, g.header.id),
    playbooks: citing(ctx, g.header.id).map((p) => ({ id: p.header.id, title: (p.shown.content as { title: string }).title, status: p.header.status })),
  });
}

// ---------- writes ----------

/** Validates the content against its source and returns what is stored: the content, the highlighted-turn snapshot and the evidence. */
function prepare(ctx: AppContext, person: Person, sourceType: GoldCaseSubmission["sourceType"], sourceRef: string | null, body: GoldCaseContent) {
  if (sourceType === "authored_example") {
    if (sourceRef != null) throw new HttpError(400, "An authored example has no source reference");
    if (!body.exampleContent) throw new HttpError(400, "Write the example or upload a .txt or .md file");
  } else if (!sourceRef) throw new HttpError(400, "Choose the case or interaction to nominate");
  validateScope(ctx, body.categoryId, body.scenarioId, body.teamScope);

  let turns: Array<{ id: string; time: string; who: string; text: string }> = [];
  let evidence = { qaScore: null as number | null, maxScore: null as number | null, reviewerNotes: null as string | null };
  if (sourceType !== "authored_example") {
    const p = prefill(ctx, sourceType, sourceRef!);
    turns = p.turns;
    evidence = p.evidence;
  }
  let highlights: string[] = [];
  if (sourceType === "qa_interaction" && turns.length) {
    highlights = [...new Set(body.highlights)];
    if (!highlights.length) throw new HttpError(400, "Highlight at least one turn");
    const unknown = highlights.find((h) => !turns.some((t) => t.id === h));
    if (unknown) throw new HttpError(400, `Unknown turn ${unknown}`);
  }
  const highlightedTurns = turns.filter((t) => highlights.includes(t.id));
  const { identifiersRemoved: _attested, ...rest } = body;
  const content: Stored = { ...rest, highlights, exampleContent: body.exampleContent, exampleFileName: body.exampleFileName };
  return { content, highlightedTurns, evidence };
}

function blockIdentifiers(ctx: AppContext, person: Person, content: Stored, turns: Array<{ text: string }>) {
  const findings = scanIdentifiers(ctx, [["title", content.title], ["recommendedHandling", content.recommendedHandling], ["appliesWhen", content.appliesWhen], ["exampleContent", content.exampleContent], ["reviewerNotes", content.reviewerNotes], ...turns.map((t): [string, string] => ["highlightedTurns", t.text])]);
  if (findings.length) throw new HttpError(422, "Remove customer identifiers before submitting", blockedBody(ctx, person.id, findings, "gold_case"));
}

/** POST /v1/gold-cases. */
export function submitGold(ctx: AppContext, person: Person, body: GoldCaseSubmission): GoldWriteResponse {
  const { sourceType, sourceRef, ...fields } = body;
  const { content, highlightedTurns, evidence } = prepare(ctx, person, sourceType, sourceRef, fields);
  blockIdentifiers(ctx, person, content, highlightedTurns);
  const reviewer = reviewerFor(ctx, person.id);
  const id = nextId(ctx, "gold_case");
  const now = new Date().toISOString();
  insertHeader(ctx, "gold_case", { id, createdBy: person.id, createdAt: now, sourceType, sourceRef: sourceType === "authored_example" ? null : sourceRef });
  insertVersion(ctx, "gold_case", { parentId: id, version: 1, content, extra: { highlightedTurns, evidence }, submittedBy: person.id, submittedAt: now, assignedReviewer: reviewer.id });
  const auditId = writeAudit(ctx.db, { actor: person.id, action: "gold_case.submitted", target: id, payload: { version: 1, sourceType, sourceRef: sourceType === "authored_example" ? null : sourceRef, assignedReviewer: reviewer.id, highlights: content.highlights.length } });
  return { id, kind: "gold_case", status: "pending_review", version: 1, assignedReviewer: reviewer.name, auditId };
}

/** POST /v1/gold-cases/{id}/revisions: a new pending version; the approved version stays live until it is approved. */
export function reviseGold(ctx: AppContext, person: Person, id: string, body: GoldCaseContent): GoldWriteResponse {
  const g = mustGold(ctx, id);
  if (pendingOf(g.versions)) throw new HttpError(409, "A revision is already waiting for review");
  const { content, highlightedTurns, evidence } = prepare(ctx, person, g.header.sourceType!, g.header.sourceRef, body);
  if (canon(content) === canon(latestOf(g.versions).content)) throw new HttpError(409, "Nothing changed");
  blockIdentifiers(ctx, person, content, highlightedTurns);
  const reviewer = reviewerFor(ctx, person.id);
  const version = latestOf(g.versions).version + 1;
  insertVersion(ctx, "gold_case", { parentId: id, version, content, extra: { highlightedTurns, evidence }, submittedBy: person.id, submittedAt: new Date().toISOString(), assignedReviewer: reviewer.id });
  const status = refreshHeader(ctx, "gold_case", id, g.header.liveVersion);
  const auditId = writeAudit(ctx.db, { actor: person.id, action: "gold_case.revised", target: id, payload: { version, assignedReviewer: reviewer.id, highlights: content.highlights.length } });
  return { id, kind: "gold_case", status, version, assignedReviewer: reviewer.name, auditId };
}
