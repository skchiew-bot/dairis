import { z } from "zod";
import { PlaybookSubmission } from "@dairis/contracts";
import { PlaybookContent, PlaybookDifference, PlaybookDraftRequest, PlaybookDraftResponse, PlaybookDetail, PlaybookList, PlaybookSummary, PlaybookVersionView, StpFlag, type GoldWriteResponse, type World } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { PlaybookDraftOut, type PlaybookDraftInput } from "../ai/types.js";
import { historyOf } from "./history.js";
import { goldInfo } from "./lookup.js";
import { nameOf, reviewerFor, type Person } from "./people.js";
import { blockedBody, scanIdentifiers } from "./scan.js";
import { canon, header, headers, insertHeader, insertVersion, liveOf, latestOf, nextId, patchVersion, pendingOf, refreshHeader, shownOf, versionsOf, type Header, type Ver } from "./store.js";
import { labels, validateScope } from "./taxonomy.js";
import { articleRefIn, draftDefaultsOf, worldTag } from "./scope.js";

type Content = PlaybookContent;
type StpFlag = z.infer<typeof StpFlag>;
type PlaybookDraftRequest = z.infer<typeof PlaybookDraftRequest>;
type StepRow = Content["steps"][number];

export interface PbInfo {
  header: Header;
  versions: Ver[];
  shown: Ver;
  live: Ver | undefined;
  pending: Ver | undefined;
  /** Why an approved playbook is kept out of Agent Assist, or null. */
  suspendedReason: string | null;
}

/** An approved playbook is suspended while any Gold Case its live version cites has no live version. */
export function suspensionReason(ctx: AppContext, live: Ver | undefined, world: World): string | null {
  if (!live) return null;
  for (const id of (live.content.goldCaseIds ?? []) as string[]) {
    const gc = goldInfo(ctx, id, world);
    if (!gc || gc.header.liveVersion == null) return `Linked Gold Case ${id} ${gc?.header.status === "withdrawn" ? "was withdrawn" : "is not approved"}`;
  }
  return null;
}

export function pbInfo(ctx: AppContext, h: Header): PbInfo {
  const versions = versionsOf(ctx, "playbook", h.id);
  const live = liveOf(h, versions);
  return { header: h, versions, shown: shownOf(h, versions), live, pending: pendingOf(versions), suspendedReason: suspensionReason(ctx, live, h.world) };
}

export const allPlaybooks = (ctx: AppContext, world: World) => headers(ctx, "playbook", world).map((h) => pbInfo(ctx, h));

/** 404 for an unknown id and for a playbook of the other world. */
export function mustPlaybook(ctx: AppContext, id: string, world: World): PbInfo {
  const h = header(ctx, "playbook", id, world);
  if (!h) throw new HttpError(404, `Playbook ${id} not found`);
  return pbInfo(ctx, h);
}

export function versionView(ctx: AppContext, v: Ver, world: World) {
  const c = v.content as Content;
  return PlaybookVersionView.parse({
    version: v.version,
    status: v.status,
    content: c,
    ...labels(ctx, c.categoryId, c.scenarioId, world),
    resolvedDifferences: v.extra.resolvedDifferences ?? [],
    submittedBy: nameOf(ctx, v.submittedBy),
    submittedAt: v.submittedAt,
    assignedReviewer: nameOf(ctx, v.assignedReviewer),
    decidedBy: v.decidedBy ? nameOf(ctx, v.decidedBy) : null,
    decidedAt: v.decidedAt,
    decisionNote: v.decisionNote,
  });
}

export function summary(ctx: AppContext, p: PbInfo): PlaybookSummary {
  const c = p.shown.content as Content;
  const decided = [...p.versions].reverse().find((v) => v.decidedAt);
  return PlaybookSummary.parse({
    id: p.header.id,
    title: c.title,
    categoryId: c.categoryId,
    scenarioId: c.scenarioId,
    ...labels(ctx, c.categoryId, c.scenarioId, p.header.world),
    status: p.header.status,
    revisionPending: p.header.liveVersion != null && !!p.pending,
    suspended: !!p.suspendedReason,
    suspendedReason: p.suspendedReason,
    submittedBy: nameOf(ctx, p.shown.submittedBy),
    approvedBy: p.live?.decidedBy ? nameOf(ctx, p.live.decidedBy) : null,
    lastApprovedAt: p.live?.decidedAt ?? null,
    reviewNotes: decided?.decisionNote ?? null,
    goldCaseIds: c.goldCaseIds,
    stepCount: c.steps.length,
    stpCandidateCount: c.steps.filter((s) => s.stpCandidate).length,
    liveVersion: p.header.liveVersion,
    latestVersion: latestOf(p.versions).version,
  });
}

export function listPlaybooks(ctx: AppContext, q: { q?: string; categoryId?: string; status?: string }, world: World) {
  const needle = q.q?.trim().toLowerCase();
  const rows = allPlaybooks(ctx, world).filter((p) => {
    const c = p.shown.content as Content;
    if (q.categoryId && c.categoryId !== q.categoryId) return false;
    if (q.status && p.header.status !== q.status) return false;
    return !needle || [p.header.id, c.title, c.appliesWhen].some((t) => t.toLowerCase().includes(needle));
  });
  const rank = (p: PbInfo) => (p.header.status === "pending_review" ? 0 : p.header.status === "approved" ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? (b.live?.decidedAt ?? "").localeCompare(a.live?.decidedAt ?? "") : 0) || a.header.id.localeCompare(b.header.id));
  const items = rows.map((p) => summary(ctx, p));
  return PlaybookList.parse({ total: items.length, items });
}

export function detail(ctx: AppContext, p: PbInfo) {
  const c = p.shown.content as Content;
  const world = p.header.world;
  return PlaybookDetail.parse({
    ...summary(ctx, p),
    live: p.live ? versionView(ctx, p.live, world) : null,
    pending: p.pending ? versionView(ctx, p.pending, world) : null,
    versions: p.versions.map((v) => versionView(ctx, v, world)),
    linkedGoldCases: c.goldCaseIds.map((id) => {
      const gc = goldInfo(ctx, id, world);
      return { id, title: gc?.shown.content.title ?? id, sourceType: gc?.header.sourceType ?? "authored_example", status: gc?.header.status ?? "withdrawn" };
    }),
    history: historyOf(ctx, p.header.id),
    automationAuthorised: false,
  });
}

// ---------- validation ----------

/** Every linked Gold Case must exist, be approved and sit in the playbook's category; a path may only cite linked cases. */
export function validateLinks(ctx: AppContext, c: { categoryId: string; goldCaseIds: string[]; steps: Array<{ branches: Array<{ goldCaseIds: string[] }> }> }, world: World) {
  for (const id of c.goldCaseIds) {
    const gc = goldInfo(ctx, id, world);
    if (!gc) throw new HttpError(404, `Gold Case ${id} not found`);
    if (!gc.live) throw new HttpError(409, `${id} is not approved`);
    if (gc.live.content.categoryId !== c.categoryId) throw new HttpError(409, `${id} is not in this playbook's category`);
  }
  const linked = new Set(c.goldCaseIds);
  for (const s of c.steps) for (const b of s.branches) for (const id of b.goldCaseIds) if (!linked.has(id)) throw new HttpError(400, `A path cites ${id}, which is not linked to this playbook`);
}

const textFields = (c: Content | z.infer<typeof PlaybookDraftResponse>["draft"]): Array<[string, string]> => [
  ["title", c.title],
  ["appliesWhen", c.appliesWhen],
  ...c.verify.map((v): [string, string] => ["verify", v.text]),
  ...c.steps.flatMap((s): Array<[string, string]> => [["steps", s.text], ...s.branches.flatMap((b): Array<[string, string]> => [["steps", b.when], ["steps", b.then]])]),
  ["escalateWhen", c.escalateWhen],
  ["closeWhen", c.closeWhen],
];

function scanOrBlock(ctx: AppContext, person: Person, c: Content) {
  const findings = scanIdentifiers(ctx, textFields(c));
  if (findings.length) throw new HttpError(422, "Remove customer identifiers before submitting", blockedBody(ctx, person.id, findings, "playbook"));
}

/** 400 `Unknown knowledge article KB-…` for any check or step that cites an article this world's knowledge base does not hold. */
function validateArticles(ctx: AppContext, c: { verify: Array<{ articleId?: string | null }>; steps: Array<{ articleId?: string | null }> }, world: World) {
  for (const i of [...c.verify, ...c.steps]) if (i.articleId && !articleRefIn(ctx, world, i.articleId)) throw new HttpError(400, `Unknown knowledge article ${i.articleId}`);
}

const withoutStp = (c: Content) => ({ ...c, steps: c.steps.map((s: StepRow) => ({ ...s, stpCandidate: false, stpNote: null })) });
const strip = ({ resolvedDifferences: _d, ...c }: PlaybookSubmission): Content => c;

// ---------- writes ----------

/** POST /v1/playbooks. */
export function submitPlaybook(ctx: AppContext, person: Person, body: PlaybookSubmission): GoldWriteResponse {
  const content = strip(body);
  const world = person.world;
  validateScope(ctx, content.categoryId, content.scenarioId, content.teamScope, world);
  validateLinks(ctx, content, world);
  validateArticles(ctx, content, world);
  scanOrBlock(ctx, person, content);
  const reviewer = reviewerFor(ctx, person.id);
  const id = nextId(ctx, "playbook", world);
  const now = new Date().toISOString();
  insertHeader(ctx, "playbook", { id, createdBy: person.id, createdAt: now, world });
  insertVersion(ctx, "playbook", { parentId: id, version: 1, content, extra: { resolvedDifferences: body.resolvedDifferences }, submittedBy: person.id, submittedAt: now, assignedReviewer: reviewer.id });
  const auditId = writeAudit(ctx.db, { actor: person.id, action: "playbook.submitted", target: id, payload: { version: 1, assignedReviewer: reviewer.id, goldCaseIds: content.goldCaseIds, ...worldTag(world) } });
  return { id, kind: "playbook", status: "pending_review", version: 1, assignedReviewer: reviewer.name, auditId };
}

/** POST /v1/playbooks/{id}/revisions. A change to anything but the STP fields needs fresh approval. */
export function revisePlaybook(ctx: AppContext, person: Person, id: string, body: PlaybookSubmission): GoldWriteResponse {
  const p = mustPlaybook(ctx, id, person.world);
  const world = p.header.world;
  const content = strip(body);
  if (p.pending) throw new HttpError(409, "A revision is already waiting for review");
  const latest = latestOf(p.versions);
  if (canon(content) === canon(latest.content)) throw new HttpError(409, "Nothing changed");
  if (canon(withoutStp(content)) === canon(withoutStp(latest.content))) throw new HttpError(409, "No material change. Use the STP flag instead.");
  validateScope(ctx, content.categoryId, content.scenarioId, content.teamScope, world);
  validateLinks(ctx, content, world);
  validateArticles(ctx, content, world);
  scanOrBlock(ctx, person, content);
  const reviewer = reviewerFor(ctx, person.id);
  const version = latest.version + 1;
  insertVersion(ctx, "playbook", { parentId: id, version, content, extra: { resolvedDifferences: body.resolvedDifferences }, submittedBy: person.id, submittedAt: new Date().toISOString(), assignedReviewer: reviewer.id });
  const status = refresh(ctx, id, p.header.liveVersion);
  const auditId = writeAudit(ctx.db, { actor: person.id, action: "playbook.revised", target: id, payload: { version, assignedReviewer: reviewer.id, goldCaseIds: content.goldCaseIds, ...worldTag(world) } });
  return { id, kind: "playbook", status, version, assignedReviewer: reviewer.name, auditId };
}

const refresh = (ctx: AppContext, id: string, live: number | null) => refreshHeader(ctx, "playbook", id, live);

/** POST /v1/playbooks/{id}/stp: flags a step on the live and pending versions in place. Never a material change, never authorises automation. */
export function flagStp(ctx: AppContext, person: Person, id: string, body: StpFlag): { response: GoldWriteResponse; reason: "stp_flagged" } {
  const p = mustPlaybook(ctx, id, person.world);
  const targets = p.versions.filter((v) => (v.status === "approved" || v.status === "pending_review") && (v.content as Content).steps.some((s) => s.id === body.stepId));
  if (!targets.length) throw new HttpError(404, `Step ${body.stepId} not found in a live or pending version`);
  const note = body.candidate ? body.note : null;
  for (const v of targets) {
    const c = v.content as Content;
    patchVersion(ctx, "playbook", v.id, { content: { ...c, steps: c.steps.map((s) => (s.id === body.stepId ? { ...s, stpCandidate: body.candidate, stpNote: note } : s)) } });
  }
  const auditId = writeAudit(ctx.db, { actor: person.id, action: "playbook.stp_flagged", target: id, payload: { stepId: body.stepId, candidate: body.candidate, versions: targets.map((v) => v.version), ...worldTag(person.world) } });
  const h = header(ctx, "playbook", id, person.world)!;
  return { response: { id, kind: "playbook", status: h.status, version: (p.live ?? targets[targets.length - 1]).version, assignedReviewer: null, auditId }, reason: "stp_flagged" };
}

/** Writes playbook.suspended for each approved playbook whose live version cites the withdrawn Gold Case. Returns their ids. */
export function suspendDependents(ctx: AppContext, person: Person, goldCaseId: string, world: World): string[] {
  const hit: string[] = [];
  for (const p of allPlaybooks(ctx, world)) {
    if (!p.live || !(p.live.content.goldCaseIds as string[]).includes(goldCaseId)) continue;
    writeAudit(ctx.db, { actor: person.id, action: "playbook.suspended", target: p.header.id, payload: { goldCaseId, version: p.live.version, ...worldTag(world) } });
    hit.push(p.header.id);
  }
  return hit;
}

/** Approved playbooks (live version) that cite a Gold Case, for the Gold Case's counts and detail. */
export const citing = (ctx: AppContext, goldCaseId: string, world: World) => allPlaybooks(ctx, world).filter((p) => [p.live, p.pending].some((v) => (v?.content.goldCaseIds as string[] | undefined)?.includes(goldCaseId)));

// ---------- drafting ----------

/** POST /v1/playbooks/draft: Airis drafts the checklist from approved Gold Cases (task playbook_draft, metered through ctx.ai). */
export async function draftPlaybook(ctx: AppContext, person: Person, req: PlaybookDraftRequest): Promise<PlaybookDraftResponse> {
  const world = person.world;
  validateScope(ctx, req.categoryId, req.scenarioId, [], world);
  const ids = [...new Set(req.goldCaseIds)];
  validateLinks(ctx, { categoryId: req.categoryId, goldCaseIds: ids, steps: [] }, world);
  const lab = labels(ctx, req.categoryId, req.scenarioId, world);
  const input: PlaybookDraftInput = {
    scenarioId: null,
    step: 0,
    categoryId: req.categoryId,
    categoryLabel: lab.categoryLabel,
    goldScenarioId: req.scenarioId,
    scenarioLabel: lab.scenarioLabel,
    goldCases: ids.map((id) => {
      const gc = goldInfo(ctx, id, world)!;
      const c = gc.live!.content;
      return { id, sourceType: gc.header.sourceType!, title: c.title, recommendedHandling: c.recommendedHandling, appliesWhen: c.appliesWhen, exampleContent: c.exampleContent ?? null };
    }),
    defaults: draftDefaultsOf(ctx, world),
  };
  const out = await ctx.ai.run("playbook_draft", input, PlaybookDraftOut, { actor: person.id });
  if (!out.output.draft.steps.length) throw new HttpError(503, "Airis could not draft this playbook right now. You can still write it by hand.");
  const draft = { ...out.output.draft, categoryId: req.categoryId, scenarioId: req.scenarioId, goldCaseIds: ids };
  const auditId = writeAudit(ctx.db, { actor: person.id, action: "playbook.drafted", target: null, payload: { goldCaseIds: ids, differences: out.output.differences.length, route: out.route, ...worldTag(world) } });
  return PlaybookDraftResponse.parse({ draft, differences: out.output.differences, confidence: out.confidence, model: out.model, auditId });
}
