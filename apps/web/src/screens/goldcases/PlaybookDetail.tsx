import { useState } from "react";
import { PolicyCaption } from "./goldWorld";
import type { PlaybookDetail, PlaybookSignal, PlaybookVersionView } from "@dairis/contracts";
import { decidePlaybook, flagPlaybookStp, getPlaybook, withdrawPlaybook } from "../../api/client";
import { Link } from "../../router";
import { Button, StatusPill } from "../../ui";
import type { Can } from "./GoldCases";
import { PlaybookEditor } from "./PlaybookEditor";
import { ReviewActions } from "./ReviewActions";
import { AuditTimeline, Block, Notice, SourceChip, StatusPills, VersionHistory } from "./parts";
import { FIXED, dateLabel } from "./goldView";
import { fromContent } from "./playbookEdit";
import { useLoad } from "./useLoad";

const signalText = (s: PlaybookSignal) =>
  s.kind === "agent_confirms" ? "You confirm it" : s.kind === "identity_verified" ? "Daisy checks identity" : s.kind === "case_opened" ? "Daisy checks a case is open"
    : s.kind === "customer_said" ? `Customer says: ${s.any.join(", ")}` : `Agent says: ${s.any.join(", ")}`;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function Changed({ on }: { on: boolean }) { return on ? <span className="gc-changed-tag">Changed From Live</span> : null; }

function Body({ v, live, canFlag, onFlag, busyStep }: { v: PlaybookVersionView; live?: PlaybookVersionView | null; canFlag: boolean; onFlag: (stepId: string, candidate: boolean) => void; busyStep: string | null }) {
  const c = v.content;
  const l = live?.content;
  const diff = (k: "appliesWhen" | "verify" | "steps" | "escalateWhen" | "closeWhen" | "title" | "teamScope" | "goldCaseIds") => !!l && !same(c[k], l[k]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className={diff("appliesWhen") ? "gc-changed" : undefined}><strong>When It Applies</strong><Changed on={diff("appliesWhen")} /><div>{c.appliesWhen}</div></div>
      <div className={diff("verify") ? "gc-changed" : undefined}>
        <strong>What the Agent Must Verify</strong><Changed on={diff("verify")} />
        <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>{c.verify.map((x) => <li key={x.id}>{x.text} <span className="caption">· {signalText(x.signal)}</span></li>)}</ul>
      </div>
      <div className={diff("steps") ? "gc-changed" : undefined}>
        <strong>Steps</strong><Changed on={diff("steps")} />
        <ol style={{ margin: "4px 0 0", paddingLeft: 22, display: "flex", flexDirection: "column", gap: 8 }}>
          {c.steps.map((s) => (
            <li key={s.id} data-step={s.id}>
              <span>{s.text}</span> <span className="caption">· {s.kind === "decision" ? "Decision" : signalText(s.signal)}</span>
              {s.stpCandidate && <> <StatusPill tone="info">{FIXED.stp}</StatusPill></>}
              {s.kind === "decision" && (
                <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{s.branches.map((b, i) => <li key={i}><strong>{b.when}:</strong> {b.then}{b.goldCaseIds.length > 0 && <span className="caption"> · {b.goldCaseIds.join(", ")}</span>}</li>)}</ul>
              )}
              {canFlag && (
                <label className="gc-check-row" style={{ minHeight: 36, fontWeight: 400 }}>
                  <input type="checkbox" checked={s.stpCandidate} disabled={busyStep === s.id} onChange={(e) => onFlag(s.id, e.target.checked)} aria-label={`Flag step ${s.text} as an STP candidate`} />
                  Flag as STP Candidate
                </label>
              )}
            </li>
          ))}
        </ol>
      </div>
      {c.notice && <div className="pb-info"><span>Notice: {c.notice}</span></div>}
      <div className={diff("escalateWhen") ? "gc-changed" : undefined}><strong>Escalate When</strong><Changed on={diff("escalateWhen")} /><div>{c.escalateWhen}</div></div>
      <div className={diff("closeWhen") ? "gc-changed" : undefined}><strong>Close When</strong><Changed on={diff("closeWhen")} /><div>{c.closeWhen}</div></div>
      <div className={diff("teamScope") ? "gc-changed" : undefined}><strong>Team Scope</strong><Changed on={diff("teamScope")} /><div>{c.teamScope.join(", ")}</div></div>
    </div>
  );
}

export function PlaybookDetailPage({ id, can, assignedToMe, refreshKey, onChanged }: { id: string; can: Can; assignedToMe: boolean; refreshKey: number; onChanged: () => void }) {
  const d = useLoad(() => getPlaybook(id), id, refreshKey);
  const [flash, setFlash] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [stpError, setStpError] = useState<string | null>(null);
  if (d.state === "loading" && !d.data) return <Block kind="loading" title="Loading the Playbook" />;
  if (!d.data) return <Block kind="error" title={d.unavailable ? "Playbook Not Found" : "Could Not Load the Playbook"} text={d.error} onRetry={d.reload} />;
  const p: PlaybookDetail = d.data;
  const latest = p.versions.slice().sort((a, b) => b.version - a.version)[0] ?? null;
  const shown = p.pending ?? p.live ?? latest;
  const done = (m: string) => { setFlash(m); onChanged(); d.reload(); };
  const flag = async (stepId: string, candidate: boolean) => {
    setBusyStep(stepId); setStpError(null);
    const step = shown?.content.steps.find((s) => s.id === stepId);
    const r = await flagPlaybookStp(p.id, { stepId, candidate, note: step?.stpNote ?? null });
    setBusyStep(null);
    if (r.ok) done(candidate ? "Flagged as an STP candidate. It is not automated." : "STP flag removed"); else setStpError(r.error);
  };
  const canRevise = can.review && !p.pending && !!latest && p.status !== "withdrawn";

  return (
    <>
      <div className="gc-row" style={{ justifyContent: "space-between" }}>
        <div className="gc-row">
          <h1 style={{ margin: 0, fontSize: 22, lineHeight: "30px", color: "var(--ink)" }}>{p.id} · {p.title}</h1>
          <StatusPills status={p.status} revisionPending={p.revisionPending} suspended={p.suspended} />
          {p.stpCandidateCount > 0 && <StatusPill tone="info">{FIXED.stp}</StatusPill>}
        </div>
        <Link to="/gold-cases/playbooks">Back to Playbooks</Link>
      </div>
      <span className="caption">{p.categoryLabel} › {p.scenarioLabel} · Submitted by {p.submittedBy}{p.approvedBy ? ` · Approved by ${p.approvedBy}` : ""}{p.lastApprovedAt ? ` · Last approved ${dateLabel(p.lastApprovedAt)}` : ""}</span>
      <PolicyCaption />
      {p.suspended && <Notice tone="alert"><strong>Suspended.</strong> {p.suspendedReason ?? "A linked Gold Case is no longer approved."} Agents do not see this playbook until a revision is approved.</Notice>}
      <Notice tone="info">{FIXED.playbook}</Notice>
      {flash && <div role="status" className="gc-notice gc-notice-ok">{flash}</div>}
      {stpError && <div role="alert" className="gc-notice gc-notice-alert">{stpError}</div>}
      {p.status === "returned" && p.reviewNotes && <Notice tone="watch"><strong>Returned:</strong> {p.reviewNotes}</Notice>}
      {p.status === "withdrawn" && p.reviewNotes && <Notice tone="alert"><strong>Withdrawn:</strong> {p.reviewNotes}</Notice>}
      {p.pending && <Notice tone="watch">Waiting for <strong>{p.pending.assignedReviewer}</strong> · Submitted by {p.pending.submittedBy} on {dateLabel(p.pending.submittedAt)} · Version {p.pending.version}</Notice>}
      <ReviewActions pending={!!p.pending} approved={p.status === "approved"} assignedToMe={assignedToMe} canReview={can.review}
        decide={(b) => decidePlaybook(p.id, b)} withdraw={(b) => withdrawPlaybook(p.id, b)} done={done} />

      <div className="gc-grid2">
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          {p.pending && (
            <section className="gc-card" aria-label="Pending Version">
              <h2>Pending Version {p.pending.version}{p.live ? " · Changes for Review" : ""}</h2>
              <Body v={p.pending} live={p.live} canFlag={can.review} onFlag={(s, c) => void flag(s, c)} busyStep={busyStep} />
            </section>
          )}
          {p.live && (
            <section className="gc-card" aria-label="Live Version">
              <h2>Live Version {p.live.version}{p.pending ? " · Still Shown to Agents" : ""}</h2>
              <Body v={p.live} canFlag={can.review && !p.pending} onFlag={(s, c) => void flag(s, c)} busyStep={busyStep} />
            </section>
          )}
          {!p.pending && !p.live && latest && (
            <section className="gc-card" aria-label="Latest Version"><h2>Version {latest.version}</h2><Body v={latest} canFlag={false} onFlag={() => undefined} busyStep={null} /></section>
          )}
          {canRevise && !editing && <div><Button variant="secondary" onClick={() => setEditing(true)}>Edit and Resubmit</Button></div>}
          {editing && latest && (
            <PlaybookEditor can={can} revise={{ id: p.id, content: (p.live ?? latest).content }} onDone={() => { setEditing(false); done("Sent for review"); }} onCancel={() => setEditing(false)} />
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <section className="gc-card" aria-label="Linked Gold Cases">
            <h2>Linked Gold Cases</h2>
            {p.linkedGoldCases.map((g) => (
              <div key={g.id} className="gc-step">
                <div className="gc-row" style={{ justifyContent: "space-between" }}><span><Link to={`/gold-cases/${g.id}`} style={{ fontWeight: 700 }}>{g.id}</Link> · {g.title}</span><SourceChip type={g.sourceType} /></div>
                <StatusPills status={g.status} />
              </div>
            ))}
          </section>
          <VersionHistory versions={p.versions} />
          <AuditTimeline history={p.history} />
        </div>
      </div>
    </>
  );
}
