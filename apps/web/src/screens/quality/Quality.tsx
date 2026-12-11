import { useEffect, useState } from "react";
import type { CalibrationSummary, EvaluationDetail, ReviewFollowUp, ReviewQueueItem } from "@dairis/contracts";
import "../shared/shared.css";
import "./quality.css";
import { useSession } from "../../api/session";
import { useEventStream } from "../../api/events";
import { Link, navigate } from "../../router";
import { ScreenHeader } from "../../shell/ScreenHeader";
import { ApiBarConnected } from "../../shell/ApiBarConnected";
import { Button, StatusPill, Tabs, titleCase } from "../../ui";
import { PageTitle, Tile, Unavailable } from "../shared/Parts";
import { BAR_COLOUR, CARD_STYLE, pillTone } from "../shared/tone";
import type { Loadable } from "../shared/load";
import { QUALITY_COPY as C } from "./copy";
import { WhatsAppCost } from "./WhatsAppCost";
import { QA_MAX, QA_MIN, QA_STEP, inQaRange, measuredOf, useQuality } from "./useQuality";

export function Quality() {
  const session = useSession();
  useEffect(() => { if (!session) navigate("/"); }, [session]);
  if (!session) return null;
  return <Screen agentId={session.agentId} token={session.token} live={session.world === "ewallet"} />;
}

/** live: a Live (Sutera Pay) session. The API serves it measured figures only; tabs resting on simulated data are hidden. */
function Screen({ agentId, token, live }: { agentId: string; token: string; live: boolean }) {
  const [tab, setTab] = useState("roi");
  const q = useQuality(tab);
  const stream = useEventStream(token, agentId, q.onEvent);
  const { reloadAll } = q;
  useEffect(() => { if (stream === "open") reloadAll(); }, [stream]); // eslint-disable-line react-hooks/exhaustive-deps
  const cov = q.coverage.data;
  return (
    <div className="q-root">
      <ScreenHeader />
      <PageTitle title={C.title}>{cov && <span className="pill-info">{cov.monthLabel}</span>}</PageTitle>
      <div className="q-scroll">
        {q.coverage.state === "ready" && cov ? (
          <section aria-label={C.headlineRegion} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="q-heads">
              {cov.heads.map((h) => <Tile key={h.key} label={h.label} value={h.value} note={h.note} accent={h.accent} valueSize={24} />)}
            </div>
            <span className="caption" style={{ fontSize: 12 }}>{measuredOf(cov)?.emptyText ?? cov.disclosure}</span>
          </section>
        ) : q.coverage.state !== "loading" && <Unavailable what="Coverage figures" unavailable={q.coverage.state === "unavailable"} error={q.coverage.error} />}
        <div className="q-tabs"><Tabs label="Views" tabs={live ? C.tabs.filter((t) => !(C.liveHiddenTabs as readonly string[]).includes(t.id)) : [...C.tabs]} value={tab} onChange={setTab} /></div>
        {tab === "roi" && <Roi q={q} live={live} />}
        {tab === "voice" && !live && <Voice voice={q.voice} />}
        {tab === "cal" && <Calibration q={q} live={live} />}
        {tab === "wa" && <WhatsAppCost active />}
      </div>
      <ApiBarConnected stream={stream} />
    </div>
  );
}

type Q = ReturnType<typeof useQuality>;
const gate = <T,>(l: Loadable<T>, what: string) =>
  l.state === "ready" || l.data ? null : l.state === "loading" || l.state === "idle" ? <span className="caption">Loading…</span> : <Unavailable what={what} unavailable={l.state === "unavailable"} error={l.error} />;
const money = (n: number) => n.toLocaleString("en-MY", { maximumFractionDigits: 0 });

/** A measured (Live) response with no Live rows behind it yet: say so plainly. */
const EmptyNote = ({ d }: { d: object | null }) => {
  const m = measuredOf(d);
  return m?.empty && m.emptyText ? <span className="caption" role="status">{m.emptyText}</span> : null;
};

function Roi({ q, live }: { q: Q; live: boolean }) {
  const sp = q.spend.data;
  const rt = q.routing.data;
  const im = q.improvements.data;
  const liveSp = sp && "measured" in sp ? sp : null;
  const simSp = sp && !("measured" in sp) ? sp : null;
  return (
    <div className="q-grid">
      <section className="q-panel">
        <h2>{live ? C.liveSpendHeading : C.spendHeading}</h2>
        {gate(q.spend, "Spend figures")}
        <EmptyNote d={sp} />
        {liveSp && (
          <table className="q-tbl">
            <thead><tr><th>{C.liveSpendHead[0]}</th><th className="q-num">{C.liveSpendHead[1]}</th><th className="q-num">{C.liveSpendHead[2]}</th></tr></thead>
            <tbody>
              {liveSp.lines.map((l) => <tr key={l.key}><td>{l.item}</td><td className="q-num">{l.volume}</td><td className="q-num">{l.cost}</td></tr>)}
              <tr><td><strong>{liveSp.totalRow.label}</strong></td><td className="q-num">{liveSp.totalRow.volume}</td><td className="q-num"><strong>{liveSp.totalRow.cost}</strong></td></tr>
            </tbody>
          </table>
        )}
        {simSp && (
          <table className="q-tbl">
            <thead><tr><th>{C.spendHead[0]}</th><th className="q-num">{C.spendHead[1]}</th><th className="q-num">{C.spendHead[2]}</th></tr></thead>
            <tbody>
              {simSp.lines.map((l) => <tr key={l.key}><td>{l.item}</td><td className="q-num">{l.volume}</td><td className="q-num">{money(l.costRm)}</td></tr>)}
              <tr><td><strong>{simSp.totalRow.label}</strong></td><td className="q-num">{simSp.totalRow.volume}</td><td className="q-num"><strong>{simSp.totalRow.cost}</strong></td></tr>
            </tbody>
          </table>
        )}
        <h3>{live ? C.liveRoutedHeading : C.routedHeading}</h3>
        {gate(q.routing, "Routing counts")}
        <EmptyNote d={rt} />
        {rt && rt.routes.map((r) => (
          <div key={r.route} title={r.tooltip} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}><span>{r.label}</span><span style={{ fontVariantNumeric: "tabular-nums", color: "var(--ink-muted)" }}>{r.valueLabel}</span></span>
            <span aria-hidden="true" style={{ height: 10, background: "var(--purple-100)", borderRadius: 4, display: "block" }}>
              <span style={{ display: "block", height: 10, borderRadius: 4, background: "var(--purple)", width: `${Math.max(r.share * 100, 0.8)}%` }} />
            </span>
          </div>
        ))}
        {rt && <span className="caption" style={{ fontSize: 12 }}>{rt.footnote}</span>}
      </section>

      {live && (
        <section className="q-panel">
          <h2>{C.liveTaskHeading}</h2>
          <span style={{ fontSize: 14, color: "var(--ink-muted)" }}>{C.liveTaskCaption}</span>
          {gate(q.spend, "Spend by task")}
          {liveSp && liveSp.byTask.length > 0 && (
            <table className="q-tbl">
              <thead><tr><th>{C.liveTaskHead[0]}</th><th className="q-num">{C.liveTaskHead[1]}</th><th className="q-num">{C.liveTaskHead[2]}</th></tr></thead>
              <tbody>{liveSp.byTask.map((l) => <tr key={l.key}><td>{l.item}</td><td className="q-num">{l.calls}</td><td className="q-num">{l.cost}</td></tr>)}</tbody>
            </table>
          )}
          {liveSp && liveSp.costPerEvaluationRm !== null && <span style={{ fontSize: 14 }}>{C.liveCostPerEvaluation}: <strong>RM {liveSp.costPerEvaluationRm.toFixed(4)}</strong></span>}
          {liveSp && liveSp.models.length > 0 && <span className="caption" style={{ fontSize: 12 }}>{C.liveModels} {liveSp.models.map((m) => `${m.provider} · ${m.model} (${m.calls})`).join(", ")}</span>}
          {liveSp && <span className="caption" style={{ fontSize: 12 }}>{liveSp.footnote}</span>}
        </section>
      )}

      {!live && <section className="q-panel">
        <h2>{C.caseHeading}</h2>
        <span style={{ fontSize: 14, color: "var(--ink-muted)" }}>{C.caseCaption}</span>
        <QaStepper value={q.qa} onChange={q.setQa} busy={q.recalculating} />
        {gate(q.spend, "Business case")}
        {simSp && (
          <table className="q-tbl" aria-busy={q.recalculating}>
            <thead><tr><th>{C.caseHead[0]}</th><th className="q-num">{C.caseHead[1]}</th><th className="q-num">{C.caseHead[2]}</th></tr></thead>
            <tbody style={{ opacity: q.recalculating ? 0.55 : 1 }}>
              {simSp.table.map((r) => <tr key={r.key}><td>{r.measure}</td><td className="q-num">{r.manual}</td><td className="q-num">{r.withAiris}</td></tr>)}
            </tbody>
          </table>
        )}
        {simSp && <span className="caption" style={{ fontSize: 12 }}>{simSp.footnote}</span>}
      </section>}

      <section className="q-panel full" aria-label={C.articulatorHeading}>
        <h2>{C.articulatorHeading}</h2>
        <span style={{ fontSize: 14, color: "var(--ink-muted)" }}>{C.articulatorCaption}</span>
        {gate(q.articulator, "Articulator AI counts")}
        {q.articulator.data && (
          <div className="q-heads">
            {C.articulatorTiles.map((t) => <Tile key={t.key} label={t.label} value={String(q.articulator.data![t.key])} note={t.note} />)}
          </div>
        )}
      </section>

      {!live && <section className="q-panel full">
        <h2>{C.improvementsHeading}</h2>
        {gate(q.improvements, "Improvements")}
        {im && (
          <div style={{ overflowX: "auto" }}>
            <table className="q-tbl">
              <thead><tr><th>{C.improvementsHead[0]}</th><th>{C.improvementsHead[1]}</th><th className="q-num">{C.improvementsHead[2]}</th><th className="q-num">{C.improvementsHead[3]}</th><th>{C.improvementsHead[4]}</th></tr></thead>
              <tbody>
                {im.improvements.map((g) => (
                  <tr key={g.id}><td>{g.fix} (from {g.fromEvaluationId})</td><td>{g.measure}</td><td className="q-num">{g.before}</td><td className="q-num">{g.after}</td><td><StatusPill tone={pillTone(g.tone)}>{g.statusLabel}</StatusPill></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {im && <span className="caption" style={{ fontSize: 12 }}>{im.footnote}</span>}
      </section>}
    </div>
  );
}

/** The judge's own QA cost per person. Changing it asks the API to recalculate (debounced). */
function QaStepper({ value, onChange, busy }: { value: number; onChange: (n: number) => void; busy: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const set = (n: number) => onChange(Math.min(QA_MAX, Math.max(QA_MIN, n)));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <label htmlFor="qa-cost" style={{ fontWeight: 600 }}>{C.qaCostLabel}</label>
      <button type="button" className="q-step" aria-label={C.lower} disabled={value <= QA_MIN} onClick={() => set(value - QA_STEP)}>−</button>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 20, fontWeight: 700 }}>
        RM
        <input id="qa-cost" type="text" inputMode="numeric" value={text} aria-invalid={!inQaRange(Number(text))}
          onChange={(e) => { setText(e.target.value); const n = Number(e.target.value.replace(/[, ]/g, "")); if (inQaRange(n)) onChange(n); }}
          onBlur={() => setText(String(value))}
          style={{ width: 88, minHeight: 40, textAlign: "center", fontFamily: "inherit", fontSize: 20, fontWeight: 700, color: "var(--ink)", border: "1.5px solid var(--line-strong)", borderRadius: 8, fontVariantNumeric: "tabular-nums" }} />
      </span>
      <button type="button" className="q-step" aria-label={C.raise} disabled={value >= QA_MAX} onClick={() => set(value + QA_STEP)}>+</button>
      <span className="caption" role="status">{busy ? C.recalculating : `RM ${money(QA_MIN)} to RM ${money(QA_MAX)} in steps of RM ${QA_STEP}`}</span>
    </div>
  );
}

function Voice({ voice }: { voice: Q["voice"] }) {
  const v = voice.data?.voice ?? null;
  return (
    <>
      {gate(voice, "The post-call evaluation")}
      {voice.data && !v && <Unavailable what="A voice transcript for this evaluation" unavailable error="This evaluation has no call transcript." />}
      {v && voice.data && <VoiceBody detail={voice.data} voice={v} />}
    </>
  );
}

function VoiceBody({ detail, voice: v }: { detail: EvaluationDetail; voice: NonNullable<EvaluationDetail["voice"]> }) {
  const canNominate = !!useSession()?.permissions?.includes("gold_case.submit");
  const first = Math.max(0, v.criteria.findIndex((k) => k.result === "Not Met"));
  const [sel, setSel] = useState(first);
  const crit = v.criteria[sel] ?? v.criteria[0];
  const hot = new Set(crit?.evidenceLines ?? []);
  const notMet = crit?.result === "Not Met";
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.25fr) minmax(360px, 1fr)", gap: 12, alignItems: "start" }}>
      <section className="q-panel" style={{ gap: 8 }}>
        <h2>{C.voiceHeading} · {v.customerName}</h2>
        <span className="caption">{v.callLine}</span>
        {v.transcript.map((l) => {
          const on = hot.has(l.id);
          return (
            <div key={l.id} className="q-line" data-line={l.id} data-hot={on}
              style={{ background: on ? (notMet ? CARD_STYLE.alert.bg : "var(--purple-100)") : "transparent", borderLeftColor: on ? (notMet ? "var(--status-critical-bg)" : "var(--purple)") : "transparent" }}>
              <span style={{ flex: "0 0 44px", color: "var(--ink-muted)", fontVariantNumeric: "tabular-nums" }}>{l.t}</span>
              <span style={{ flex: "0 0 74px", fontWeight: 600 }}>{l.who}</span>
              <span>{l.text}</span>
            </div>
          );
        })}
      </section>
      <section className="q-panel" style={{ gap: 8 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <h2>{C.voiceScoreHeading}</h2>
          <strong style={{ fontSize: 22 }} aria-label={`${v.score} of ${v.maxScore}`}>{v.score} / {v.maxScore}</strong>
        </div>
        <span className="caption">{v.summaryLine} · {C.voiceHint}</span>
        {canNominate && (
          <span><Link to={`/gold-cases/new?sourceType=qa_interaction&sourceRef=${encodeURIComponent(detail.id)}`} style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 18px", borderRadius: 999, background: "var(--purple)", color: "#fff", fontWeight: 600, textDecoration: "none" }}>Nominate as Gold Case</Link></span>
        )}
        {v.criteria.map((k, i) => {
          const on = i === sel;
          const bad = k.result === "Not Met";
          return (
            <button key={k.id} type="button" className="q-crit" aria-pressed={on} onClick={() => setSel(i)}
              style={{ border: `1.5px solid ${on ? "var(--purple)" : "var(--line)"}`, background: on ? "var(--purple-100)" : "#fff" }}>
              <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong style={{ fontSize: 15 }}>{k.name}</strong>
                <StatusPill tone={bad ? "alert" : "ok"}>{k.result}</StatusPill>
              </span>
              <span>{k.why}</span>
            </button>
          );
        })}
      </section>
    </div>
  );
}

const FOLLOW_UP: Record<ReviewFollowUp["kind"], string> = {
  coaching_item: "Coaching Item Created",
  rubric_proposal: "Rubric Proposal Created",
  calibration_case: "Calibration Case Logged",
  knowledge_update: "Knowledge Update Recorded",
};
const followUpDetail = (f: ReviewFollowUp) => (f.kind === "coaching_item" ? f.agentName : f.kind === "rubric_proposal" ? f.rubric : "");

function Calibration({ q, live }: { q: Q; live: boolean }) {
  const cal: CalibrationSummary | null = q.calibration;
  const rt = q.routing.data && !("measured" in q.routing.data) ? q.routing.data : null;
  return (
    <div className="q-grid" style={{ gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)" }}>
      <div className="full q-heads" aria-label="Calibration">
        {cal ? cal.tiles.map((t) => <Tile key={t.key} label={t.label} value={t.value} note={t.note} />) : gate(q.queue, "Calibration")}
      </div>
      <section className="q-panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h2>{live ? C.liveQueueHeading : C.queueHeading}</h2>
          {q.queue.state === "ready" && <StatusPill tone={q.pendingCount > 0 ? "watch" : "ok"}>{q.pendingCount} Pending</StatusPill>}
        </div>
        <span className="caption">{live ? C.liveQueueCaption : C.queueCaption}</span>
        {gate(q.queue, "The review queue")}
        <EmptyNote d={q.queue.data} />
        {q.reviewNote && <div role="alert" style={{ background: "var(--status-alert-bg)", color: "var(--status-alert-ink)", borderRadius: 8, padding: "6px 10px", fontSize: 14 }}>{q.reviewNote}</div>}
        {q.cards.map((r) => <ReviewCard key={r.id} r={r} busy={q.busyReview === r.id} onReview={q.review} />)}
      </section>
      <section className="q-panel">
        {!live && <h2>{C.distilHeading}</h2>}
        {!live && gate(q.routing, "The model comparison")}
        {!live && rt && (
          <table className="q-tbl">
            <thead><tr><th>{C.distilHead}</th><th className="q-num">{C.distilledCol}</th><th className="q-num">{C.referenceCol}</th></tr></thead>
            <tbody>{rt.distillationTable.map((r) => <tr key={r.measure}><td>{r.measure}</td><td className="q-num">{r.distilled}</td><td className="q-num">{r.reference}</td></tr>)}</tbody>
          </table>
        )}
        {live ? <h2>{C.liveChangesHeading}</h2> : <h3>{C.changesHeading}</h3>}
        {cal?.changes.map((c) => (
          <div key={c.key} className="q-change" style={{ borderLeftColor: BAR_COLOUR[c.tone] }}><strong style={{ fontWeight: 600 }}>{c.label}:</strong> {c.text}</div>
        ))}
      </section>
    </div>
  );
}

function ReviewCard({ r, busy, onReview }: { r: ReviewQueueItem; busy: boolean; onReview: (r: ReviewQueueItem, o: "upheld" | "overridden") => Promise<void> }) {
  const done = r.status !== "pending" && r.result;
  const over = r.status === "overridden";
  const st = CARD_STYLE[over ? "watch" : "ok"];
  return (
    <div className="q-review" data-review={r.id}>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <strong>{r.id} · {r.channel} · Agent {r.agentName}</strong>
        <span className="caption">Reference model confidence {r.referenceConfidence.toFixed(2)}</span>
      </span>
      <span><strong style={{ fontWeight: 600 }}>Airis finding:</strong> {r.finding}</span>
      <span style={{ fontSize: 14, color: "var(--ink-muted)" }}>{r.evidence}</span>
      {!done && (
        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button disabled={busy} onClick={() => void onReview(r, "upheld")} style={{ borderRadius: 999, fontWeight: 700 }}>{C.uphold}</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void onReview(r, "overridden")} style={{ borderRadius: 999, fontWeight: 700 }}>{titleCase(`Override: ${r.suggestedOverride.reason}`)}</Button>
        </span>
      )}
      {done && r.result && (
        <div role="status" style={{ background: st.bg, border: `1px solid ${st.line}`, borderRadius: 10, padding: "8px 12px", fontSize: 14, display: "flex", flexDirection: "column", gap: 4 }}>
          <span><strong>{r.result.outcomeText}</strong> {r.result.nextText}</span>
          {r.result.followUp && <span style={{ fontWeight: 600 }}>{FOLLOW_UP[r.result.followUp.kind]}{followUpDetail(r.result.followUp) && ` · ${followUpDetail(r.result.followUp)}`}</span>}
        </div>
      )}
    </div>
  );
}
