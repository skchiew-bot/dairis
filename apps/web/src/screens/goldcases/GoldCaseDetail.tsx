import { useState, type ReactNode } from "react";
import { PolicyCaption } from "./goldWorld";
import type { GoldCaseDetail, GoldVersionView } from "@dairis/contracts";
import { decideGoldCase, getGoldCase, withdrawGoldCase } from "../../api/client";
import { Link } from "../../router";
import { Button, StatusPill } from "../../ui";
import type { Can } from "./GoldCases";
import { GoldCaseForm } from "./SubmitForm";
import { ReviewActions } from "./ReviewActions";
import { AuditTimeline, Block, Notice, SourceChip, StatusPills, VersionHistory } from "./parts";
import { FIXED, changedFields, comparisonHint, dateLabel, type FieldChange } from "./goldView";
import { useLoad } from "./useLoad";

function Item({ label, field, changed, was, children }: { label: string; field: FieldChange["field"]; changed: FieldChange[]; was?: string | null; children: ReactNode }) {
  const hit = changed.some((c) => c.field === field);
  return (
    <>
      <dt>{label}</dt>
      <dd className={hit ? "gc-changed" : undefined} data-changed={hit || undefined}>
        {children}{hit && <span className="gc-changed-tag">Changed From Live</span>}
        {hit && was ? <span className="caption" style={{ display: "block" }}>Live version says: {was}</span> : null}
      </dd>
    </>
  );
}

/** One version's content. When `live` is given, every field that differs from it is marked. */
function VersionBody({ v, live, authored }: { v: GoldVersionView; live?: GoldVersionView | null; authored: boolean }) {
  const ch = changedFields(live ?? null, v);
  const c = v.content;
  return (
    <dl className="gc-dl">
      <Item label="Title" field="title" changed={ch} was={live?.content.title}>{c.title}</Item>
      <Item label="Category › Scenario" field="scenario" changed={ch.filter((x) => x.field === "scenario" || x.field === "category").map((x) => ({ ...x, field: "scenario" as const }))} was={live ? `${live.categoryLabel} › ${live.scenarioLabel}` : null}>{v.categoryLabel} › {v.scenarioLabel}</Item>
      <Item label="When It Applies" field="appliesWhen" changed={ch} was={live?.content.appliesWhen}>{c.appliesWhen}</Item>
      <Item label="Recommended Handling" field="recommendedHandling" changed={ch} was={live?.content.recommendedHandling}>{c.recommendedHandling}</Item>
      {authored && c.exampleContent && <Item label="Worked Example" field="exampleContent" changed={ch} was={live?.content.exampleContent}>{c.exampleFileName ? `${c.exampleFileName}\n` : ""}{c.exampleContent}</Item>}
      <Item label="Team Scope" field="teamScope" changed={ch} was={live?.content.teamScope.join(", ")}>{c.teamScope.join(", ")}</Item>
      {c.reviewerNotes && <Item label="Submitter Notes" field="reviewerNotes" changed={ch} was={live?.content.reviewerNotes}>{c.reviewerNotes}</Item>}
    </dl>
  );
}

function Evidence({ v }: { v: GoldVersionView }) {
  const e = v.evidence;
  if (e.qaScore === null && !e.reviewerNotes && v.highlightedTurns.length === 0) return null;
  const hot = new Set(v.content.highlights);
  return (
    <section className="gc-card" aria-label="Evidence">
      <h2>Evidence</h2>
      {e.qaScore !== null && <div className="gc-row"><StatusPill tone="info">{`QA Score ${e.qaScore} / ${e.maxScore ?? 100}`}</StatusPill><span className="caption">Evidence only · A QA score never publishes a Gold Case</span></div>}
      {e.reviewerNotes && <p style={{ margin: 0 }}><strong>QA reviewer notes:</strong> {e.reviewerNotes}</p>}
      {v.highlightedTurns.length > 0 && (
        <div role="list" aria-label="Highlighted turns" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {v.highlightedTurns.map((t) => (
            <div role="listitem" key={t.id} className="gc-turn" data-hot={hot.has(t.id)}>
              <span style={{ flex: "0 0 36px", color: "var(--ink-muted)", fontVariantNumeric: "tabular-nums" }}>{t.id}</span>
              <span style={{ flex: "0 0 74px", fontWeight: 600 }}>{t.who}</span>
              <span>{t.text}</span>
              {hot.has(t.id) && <span className="gc-changed-tag" style={{ marginLeft: "auto" }}>Highlighted</span>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function GoldCaseDetailPage({ id, can, assignedToMe, refreshKey, onChanged }: { id: string; can: Can; assignedToMe: boolean; refreshKey: number; onChanged: () => void }) {
  const d = useLoad(() => getGoldCase(id), id, refreshKey);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  if (d.state === "loading" && !d.data) return <Block kind="loading" title="Loading the Gold Case" />;
  if (!d.data) return <Block kind="error" title={d.unavailable ? "Gold Case Not Found" : "Could Not Load the Gold Case"} text={d.error} onRetry={d.reload} />;
  const g: GoldCaseDetail = d.data;
  const authored = g.sourceType === "authored_example";
  const shown = g.pending ?? g.live ?? g.versions.slice().sort((a, b) => b.version - a.version)[0] ?? null;
  const base = g.versions.slice().sort((a, b) => b.version - a.version)[0] ?? null;
  const canRevise = can.submit && !g.pending && !!base && g.status !== "withdrawn";
  const done = (m: string) => { setFlash(m); onChanged(); d.reload(); };

  return (
    <>
      <div className="gc-row" style={{ justifyContent: "space-between" }}>
        <div className="gc-row">
          <h1 style={{ margin: 0, fontSize: 22, lineHeight: "30px", color: "var(--ink)" }}>{g.id} · {g.title}</h1>
          <StatusPills status={g.status} revisionPending={g.revisionPending} />
          <SourceChip type={g.sourceType} />
        </div>
        <Link to="/gold-cases">Back to Library</Link>
      </div>
      <span className="caption">{g.categoryLabel} › {g.scenarioLabel} · {g.sourceTypeLabel}{g.sourceRef ? ` · ${g.sourceRef}` : ""} · Submitted by {g.submittedBy}{g.approvedBy ? ` · Approved by ${g.approvedBy}` : ""}{g.lastApprovedAt ? ` · Last approved ${dateLabel(g.lastApprovedAt)}` : ""}</span>
      <PolicyCaption />
      {flash && <div role="status" className="gc-notice gc-notice-ok">{flash}</div>}
      {g.status === "returned" && g.reviewNotes && <Notice tone="watch"><strong>Returned:</strong> {g.reviewNotes}</Notice>}
      {g.status === "withdrawn" && g.reviewNotes && <Notice tone="alert"><strong>Withdrawn:</strong> {g.reviewNotes}</Notice>}
      {g.pending && (
        <Notice tone="watch">Waiting for <strong>{g.pending.assignedReviewer}</strong> · Submitted by {g.pending.submittedBy} on {dateLabel(g.pending.submittedAt)} · Version {g.pending.version}</Notice>
      )}
      <ReviewActions pending={!!g.pending} approved={g.status === "approved"} assignedToMe={assignedToMe} canReview={can.review}
        decide={(b) => decideGoldCase(g.id, b)} withdraw={(b) => withdrawGoldCase(g.id, b)} done={done} />

      <div className="gc-grid2">
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          {g.pending && (
            <section className="gc-card" aria-label="Pending Version">
              <h2>Pending Version {g.pending.version}{g.live ? " · Changes for Review" : ""}</h2>
              <VersionBody v={g.pending} live={g.live} authored={authored} />
            </section>
          )}
          {g.live && (
            <section className="gc-card" aria-label="Live Version">
              <h2>Live Version {g.live.version}{g.pending ? " · Still Shown to Agents" : ""}</h2>
              <VersionBody v={g.live} authored={authored} />
            </section>
          )}
          {!g.pending && !g.live && shown && (
            <section className="gc-card" aria-label="Latest Version">
              <h2>Version {shown.version}</h2>
              <VersionBody v={shown} authored={authored} />
            </section>
          )}
          {shown && <Evidence v={g.pending ?? shown} />}
          {canRevise && !editing && <div><Button variant="secondary" onClick={() => setEditing(true)}>Edit and Resubmit</Button></div>}
          {editing && base && (
            <section className="gc-card" aria-label="Edit and Resubmit">
              <h2>Edit and Resubmit</h2>
              <GoldCaseForm revise={{ id: g.id, version: base, sourceType: g.sourceType }} can={can}
                onSent={(r) => { setEditing(false); done(`Sent to ${r.assignedReviewer ?? "a reviewer"} for review`); }} onCancel={() => setEditing(false)} />
            </section>
          )}
          <Notice tone="info">{FIXED.submit}</Notice>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <section className="gc-card" aria-label="Same Category">
            <h2>Same Category</h2>
            <span className="caption">Approved cases in {g.categoryLabel}. Check for duplicates and handling that disagrees.</span>
            {g.sameCategory.length === 0 && <span>No other approved cases in this category yet.</span>}
            {g.sameCategory.map((c) => {
              const h = comparisonHint(c);
              return (
                <div key={c.id} className="gc-step" data-compare={c.id}>
                  <div className="gc-row" style={{ justifyContent: "space-between" }}>
                    <span><Link to={`/gold-cases/${c.id}`} style={{ fontWeight: 700 }}>{c.id}</Link> · {c.title}</span>
                    <SourceChip type={c.sourceType} />
                  </div>
                  <span className="caption">{c.scenarioLabel}</span>
                  {h && <StatusPill tone={h.tone}>{h.text}</StatusPill>}
                  <span><strong>Applies when:</strong> {c.appliesWhen}</span>
                  <span style={{ whiteSpace: "pre-line" }}><strong>Handling:</strong> {c.recommendedHandling}</span>
                </div>
              );
            })}
          </section>
          {g.playbooks.length > 0 && (
            <section className="gc-card" aria-label="Playbooks That Use This Case">
              <h2>Playbooks That Use This Case</h2>
              {g.playbooks.map((p) => <div key={p.id} className="gc-row"><Link to={`/gold-cases/playbooks/${p.id}`} style={{ fontWeight: 700 }}>{p.id}</Link> {p.title} <StatusPills status={p.status} /></div>)}
            </section>
          )}
          <VersionHistory versions={g.versions} />
          <AuditTimeline history={g.history} />
        </div>
      </div>
    </>
  );
}
