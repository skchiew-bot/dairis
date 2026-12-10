import { useEffect, useRef, useState } from "react";
import type { ChatSummary, DemoChatView, DemoEvent, DemoEventCategory, DemoRunState, DemoScenarioSet, DemoSetId, InteractionChannel, InteractionEffortDetail } from "@dairis/contracts";
import type { z } from "zod";
import "../shared/shared.css";
import "../quality/quality.css";
import "../monitoring/monitoring.css";
import "./demo.css";
import { useEventStream } from "../../api/events";
import { useSession } from "../../api/session";
import { navigate } from "../../router";
import { ApiBarConnected } from "../../shell/ApiBarConnected";
import { ScreenHeader } from "../../shell/ScreenHeader";
import { Button, StatusPill, type Tone } from "../../ui";
import { PageTitle, Unavailable } from "../shared/Parts";
import { timeLabel, timeLabelSeconds, type Loadable } from "../shared/load";
import { useNow } from "../workbench/Inbox";
import { StateMessage } from "../workbench/StateMessage";
import { EffortBar, EffortLegend } from "../monitoring/EffortBar";
import { FocusTimeline } from "../monitoring/FocusTimeline";
import { effortRows, effortScale, elapsedLabel } from "../monitoring/monitoringView";
import {
  CATEGORY_LABEL, CATEGORY_ORDER, CATEGORY_TONE, CHANNEL_LABEL, CHANNEL_LOOK, canControlDemo, categoryCounts, filterEvents, goldLines, healthTables, msLabel, pickerChats,
  routeTone, runLabel, shortId, stateRows,
} from "./demoView";
import { useDemoControl } from "./useDemoControl";

type Summary = z.infer<typeof ChatSummary>;
type Demo = ReturnType<typeof useDemoControl>;

const SECTION_LABEL: Record<Summary["section"], string> = { warm: "In Queue", pulse: "Pulse Check", active: "Active", ended: "Ended" };
const TONE_VARS: Record<Tone, { background: string; color: string }> = {
  ok: { background: "var(--status-ok-bg)", color: "var(--status-ok-ink)" },
  watch: { background: "var(--status-watch-bg)", color: "var(--status-watch-ink)" },
  alert: { background: "var(--status-alert-bg)", color: "var(--status-alert-ink)" },
  critical: { background: "var(--status-critical-bg)", color: "var(--status-critical-ink)" },
  info: { background: "var(--status-info-bg)", color: "var(--status-info-ink)" },
  neutral: { background: "var(--status-neutral-bg)", color: "var(--status-neutral-ink)" },
};
const channelLabel = (c: string) => CHANNEL_LABEL[c as InteractionChannel] ?? c;

export function DemoControl() {
  const session = useSession();
  useEffect(() => { if (!session) navigate("/"); }, [session]);
  if (!session) return null;
  if (!canControlDemo(session)) {
    const live = session.mode !== "simulator" || session.world === "ewallet";
    return (
      <div className="q-root">
        <ScreenHeader />
        <PageTitle title="Demo Control Center" />
        <div className="q-scroll">
          <div role="status" className="q-panel" style={{ maxWidth: 560 }}>
            <h2>{live ? "Simulator Mode Only" : "Demo Control Needed"}</h2>
            <p style={{ margin: 0 }}>{live ? "The Demo Control Center works in Simulator mode only. Sign in to Simulator mode to use it." : "This screen needs the Demo Control permission. Ask a Team Lead to run the demo."}</p>
          </div>
        </div>
        <ApiBarConnected />
      </div>
    );
  }
  return <Screen agentId={session.agentId} token={session.token} />;
}

function Screen({ agentId, token }: { agentId: string; token: string }) {
  const d = useDemoControl();
  const stream = useEventStream(token, agentId, d.onEvent);
  const now = useNow();
  const sets = d.sets.data?.sets ?? [];
  const run = d.run.data;
  // The Workbench opens in its own named window; it shares this tab's sign-in, so focus moves between the two are recorded for real.
  const openWorkbench = () => { window.open("/workbench", "dairis-workbench"); };

  return (
    <div className="q-root">
      <ScreenHeader />
      <PageTitle title="Demo Control Center">
        <span className="pill-info" data-run>{runLabel(run, sets)}</span>
        <span className="caption">Simulator world only · Every customer is fictional</span>
        <span style={{ flex: 1 }} />
        <Button variant="secondary" onClick={openWorkbench} style={{ borderRadius: 999, padding: "0 18px", minHeight: 40 }}>Open Agent Workbench</Button>
      </PageTitle>
      <div className="q-scroll">
        <div className="dc-top">
          <SetsPanel sets={d.sets} run={run} busy={d.busy} note={d.note} onStart={(id) => void d.start(id)} />
          <CustomerPanel d={d} />
          <div className="dc-col">
            <StatePanel view={d.view} selected={d.selected} now={now} />
            <EventsPanel d={d} />
          </div>
        </div>
        <div className="dc-bottom">
          <EffortPanel effort={d.effort} selected={d.selected} now={now} />
          <GoldPanel d={d} />
          <ApiPanel d={d} />
        </div>
      </div>
      <ApiBarConnected stream={stream} />
    </div>
  );
}

function SetsPanel({ sets, run, busy, note, onStart }: { sets: Demo["sets"]; run: DemoRunState | null; busy: boolean; note: string | null; onStart: (id: DemoSetId) => void }) {
  const list = sets.data?.sets ?? [];
  const [shown, setShown] = useState<DemoSetId | null>(null);
  const id = shown ?? run?.setId ?? list[0]?.id ?? null;
  const set = list.find((s) => s.id === id) ?? null;
  return (
    <section className="q-panel dc-panel" aria-label="Scenario Sets">
      <h2>Scenario Sets</h2>
      {!sets.data && sets.state === "loading" && <StateMessage kind="loading" title="Loading the Sets" />}
      {!sets.data && (sets.state === "unavailable" || sets.state === "error") && <Unavailable what="The scenario sets" unavailable={sets.state === "unavailable"} error={sets.error} />}
      {set && (
        <>
          <div className="dc-sets" role="group" aria-label="Choose a Set">
            {list.map((s) => (
              <button key={s.id} type="button" className="dc-set" aria-pressed={s.id === id} onClick={() => setShown(s.id)} data-set={s.id}>
                <strong>{s.title}{run?.setId === s.id && <span className="dc-running">Running</span>}</strong>
                <span>{s.scenarios.length} customer{s.scenarios.length === 1 ? "" : "s"} · {[...new Set(s.scenarios.map((x) => CHANNEL_LABEL[x.channel]))].join(", ")}</span>
              </button>
            ))}
          </div>
          <div className="dc-actions">
            <Button disabled={busy} onClick={() => onStart(set.id)}>Start Set</Button>
            <Button variant="secondary" disabled={busy || !run?.setId} onClick={() => run?.setId && onStart(run.setId)} title="Resets the Simulator world and plays the running set again from the start">Reset</Button>
          </div>
          {note && <p role="status" className="caption" style={{ margin: 0, fontWeight: 600 }}>{note}</p>}
          <SetDetail set={set} />
        </>
      )}
    </section>
  );
}

function SetDetail({ set }: { set: DemoScenarioSet }) {
  return (
    <div className="dc-detail dc-fill" data-set-detail={set.id}>
      <p style={{ margin: 0 }}>{set.description}</p>
      <h3>Customers</h3>
      <ul className="dc-who">
        {set.scenarios.map((s) => (
          <li key={s.scenarioId}><strong>{s.customerName} · {CHANNEL_LABEL[s.channel]}</strong><span className="caption">{s.story}</span></li>
        ))}
      </ul>
      <h3>Steps</h3>
      <ol className="dc-list">{set.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
      <h3>What It Shows</h3>
      <ul className="dc-list">{set.showcases.map((s, i) => <li key={i}>{s}</li>)}</ul>
    </div>
  );
}

function CustomerPanel({ d }: { d: Demo }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const chats = pickerChats(d.chats.data?.chats ?? []);
  const v = d.view.data;
  const ended = v?.state.section === "ended";
  const mail = !!v && CHANNEL_LOOK[v.state.channel].kind === "mail";
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    const e = await d.sendAsCustomer(t);
    setErr(e);
    if (!e) setText("");
  };
  return (
    <section className="q-panel dc-panel" aria-label="Customer View">
      <h2>Customer View</h2>
      <label className="dc-picker">
        Chat
        <select value={d.selected ?? ""} onChange={(e) => d.select(e.target.value || null)} disabled={chats.length === 0}>
          {chats.length === 0 && <option value="">No chats yet</option>}
          {chats.map((c) => <option key={c.id} value={c.id}>{c.id} · {c.customerName} · {channelLabel(c.channel)} · {SECTION_LABEL[c.section]}</option>)}
        </select>
      </label>
      {!d.selected && <StateMessage kind="empty" title="No Chat Yet" text="Start a set, then go Available in the Agent Workbench. Customers arrive one by one." />}
      {d.selected && !v && d.view.state === "unavailable" && <Unavailable what="The customer view" unavailable error={d.view.error} />}
      {d.selected && !v && d.view.state === "error" && <Unavailable what="The customer view" unavailable={false} error={d.view.error} />}
      {d.selected && !v && (d.view.state === "loading" || d.view.state === "idle") && <StateMessage kind="loading" title="Loading the Chat" />}
      {v && (
        <div className="dc-device" data-channel={v.state.channel} style={{ background: CHANNEL_LOOK[v.state.channel].surface }}>
          <div className="dc-device-head" style={{ background: CHANNEL_LOOK[v.state.channel].header }}>
            <strong>{CHANNEL_LOOK[v.state.channel].title} · {v.state.customerName}</strong>
            <StatusPill tone={v.state.section === "ended" ? "neutral" : v.state.section === "warm" ? "watch" : "info"}>{v.state.sectionLabel || SECTION_LABEL[v.state.section]}</StatusPill>
          </div>
          {v.emailSubject && <div className="caption" style={{ padding: "6px 12px", background: "#fff", borderBottom: "1px solid var(--line)" }}>Subject: <strong style={{ color: "var(--ink)" }}>{v.emailSubject}</strong></div>}
          <Transcript view={v} />
          <div className="dc-compose">
            <textarea aria-label="Type as the customer" placeholder={ended ? "This chat has ended" : mail ? "Write the customer's email" : "Type as the customer"} value={text} disabled={ended || d.busy}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !mail) { e.preventDefault(); void send(); } }} />
            <div className="dc-compose-row">
              <span className="caption" style={{ flex: 1 }}>{err ? <span role="alert" style={{ color: "var(--status-alert-ink)", fontWeight: 600 }}>{err}</span> : `Sent through the ${CHANNEL_LABEL[v.state.channel]} route`}</span>
              <Button disabled={ended || d.busy || !text.trim()} onClick={() => void send()}>{mail ? "Send Email" : "Send as Customer"}</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Transcript({ view }: { view: DemoChatView }) {
  const end = useRef<HTMLLIElement>(null);
  const look = CHANNEL_LOOK[view.state.channel];
  const n = view.transcript.length;
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [n]);
  return (
    <ol className="dc-thread" aria-label="Messages the customer sees">
      {n === 0 && <li className="caption" style={{ margin: "auto" }}>No messages yet.</li>}
      {view.transcript.map((m) => {
        const own = m.side === "customer";
        if (look.kind === "mail") {
          return (
            <li key={m.id} className={`dc-mail${own ? " own" : ""}`} style={{ background: own ? look.ownBg : look.otherBg }}>
              <span className="dc-mail-head"><strong>{own ? `${view.state.customerName} (You)` : `${m.author} · Support`}</strong><span>{timeLabel(m.sentAt)}</span></span>
              <span className="dc-mail-body">{m.text}</span>
            </li>
          );
        }
        return (
          <li key={m.id} className={`dc-bubble${own ? " own" : ""}`} style={{ background: own ? look.ownBg : look.otherBg }}>
            {!own && <strong style={{ display: "block", fontSize: 12.5 }}>{m.author}</strong>}
            {m.text}
            <span className="dc-meta">{timeLabel(m.sentAt)}</span>
          </li>
        );
      })}
      <li ref={end} aria-hidden="true" style={{ height: 1 }} />
    </ol>
  );
}

function StatePanel({ view, selected, now }: { view: Loadable<DemoChatView>; selected: string | null; now: number }) {
  const s = view.data?.state;
  return (
    <section className="q-panel dc-panel" aria-label="Agent and Conversation State" style={{ flexShrink: 0 }}>
      <div className="dc-head">
        <h2>Agent and Conversation State</h2>
        {s && <StatusPill tone={s.agentName ? "info" : "neutral"}>{s.agentName ? `Agent: ${s.agentName}` : "Not Assigned"}</StatusPill>}
        {s?.customerQuiet && <StatusPill tone="watch">Customer Goes Quiet</StatusPill>}
      </div>
      {!selected && <p className="caption" style={{ margin: 0 }}>Pick a chat to see its state.</p>}
      {selected && !s && <p className="caption" style={{ margin: 0 }}>{view.state === "unavailable" ? "Not available yet" : view.state === "error" ? view.error : "Loading…"}</p>}
      {s && (
        <dl className="dc-state">
          {stateRows(s, now).map((r) => (
            <div key={r.key} className="dc-cell" data-state={r.key}>
              <dt>{r.label}</dt>
              <dd><StatusPill tone={r.tone} blink={r.blink}>{r.value}</StatusPill>{r.detail && <span className="caption">{r.detail}</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function EventsPanel({ d }: { d: Demo }) {
  const [on, setOn] = useState<Set<DemoEventCategory>>(() => new Set(CATEGORY_ORDER));
  const [chatOnly, setChatOnly] = useState(false);
  const counts = categoryCounts(d.events);
  const shown = filterEvents(d.events, on, chatOnly ? d.selected : null);
  const toggle = (c: DemoEventCategory) => setOn((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  return (
    <section className="q-panel dc-panel" aria-label="Behavioural and Airis Event Stream" style={{ flex: 1 }}>
      <div className="dc-head">
        <h2>Behavioural and Airis Event Stream</h2>
        <span className="caption">Every 1.5 s and on each live event</span>
      </div>
      <div className="dc-chips" role="group" aria-label="Filter by Category">
        {CATEGORY_ORDER.map((c) => (
          <button key={c} type="button" className="dc-chip" aria-pressed={on.has(c)} onClick={() => toggle(c)} data-category={c}>{CATEGORY_LABEL[c]}<span className="n">{counts[c]}</span></button>
        ))}
        <button type="button" className="dc-chip" aria-pressed={chatOnly} disabled={!d.selected} onClick={() => setChatOnly((x) => !x)}>This Chat Only</button>
      </div>
      <div className="dc-fill">
        {d.eventsState.state === "unavailable" && <Unavailable what="The event stream" unavailable />}
        {d.eventsState.state === "error" && d.events.length === 0 && <Unavailable what="The event stream" unavailable={false} error={d.eventsState.error} />}
        {d.eventsState.state === "ready" && shown.length === 0 && <p className="caption" style={{ margin: 0 }}>No events yet{d.events.length ? " for these filters" : ""}.</p>}
        <ol className="dc-events" aria-label="Events, newest first">
          {shown.map((e) => <EventRow key={e.id} e={e} onTrace={(id) => void d.openTrace(id)} />)}
        </ol>
      </div>
    </section>
  );
}

function EventRow({ e, onTrace }: { e: DemoEvent; onTrace: (id: string) => void }) {
  return (
    <li className="dc-event" data-category={e.category} data-action={e.action}>
      <time dateTime={e.at}>{timeLabelSeconds(e.at)}</time>
      <span><span className="dc-cat" style={TONE_VARS[CATEGORY_TONE[e.category]]}>{CATEGORY_LABEL[e.category]}</span></span>
      <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
        <span className="dc-event-sum">{e.summary}</span>
        <span className="dc-event-meta">
          <span>{e.actor}</span>
          {e.chatId && <span>{e.chatId}</span>}
          {e.correlationId && <button type="button" className="dc-corr" title={`Correlation id ${e.correlationId}. Open its trace.`} onClick={() => onTrace(e.correlationId!)}>{shortId(e.correlationId)}</button>}
          {e.latencyMs !== null && <span>{msLabel(e.latencyMs)}</span>}
        </span>
      </span>
    </li>
  );
}

function EffortPanel({ effort, selected, now }: { effort: Loadable<InteractionEffortDetail>; selected: string | null; now: number }) {
  const e = effort.data;
  return (
    <section className="q-panel" aria-label="Effort to Resolution">
      <div className="dc-head">
        <h2>Effort to Resolution</h2>
        {e && <strong style={{ fontVariantNumeric: "tabular-nums" }}>{elapsedLabel(e.effort.effortSec)}</strong>}
      </div>
      {!selected && <p className="caption" style={{ margin: 0 }}>Pick a chat to see its effort.</p>}
      {selected && !e && (effort.state === "unavailable" || effort.state === "error") && <Unavailable what="Effort to Resolution" unavailable={effort.state === "unavailable"} error={effort.error} />}
      {selected && !e && (effort.state === "loading" || effort.state === "idle") && <p className="caption" style={{ margin: 0 }}>Loading…</p>}
      {e && (
        <>
          <EffortBar effort={e.effort} scale={effortScale([e.effort])} size="large" />
          <EffortLegend />
          <FocusTimeline detail={e} now={now} />
          <div className="dc-scroll">
            <table className="q-tbl dc-tbl">
              <thead><tr><th>Figure</th><th className="q-num">Time</th><th>What It Means</th></tr></thead>
              <tbody>
                {effortRows(e.effort).map((r) => (
                  <tr key={r.key} data-figure={r.key}>
                    <td>{r.colour && <span aria-hidden="true" className="mon-swatch" style={{ background: r.colour }} />}{r.label}</td>
                    <td className="q-num">{r.value}</td>
                    <td className="caption">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function GoldPanel({ d }: { d: Demo }) {
  const p = d.panel.data;
  const lines = goldLines(p?.brief, d.view.data?.state.assist);
  return (
    <section className="q-panel" aria-label="Gold Case Recommendations">
      <h2>Gold Case Recommendations</h2>
      <span className="caption">From the Agent Brief and the help Airis offered on this chat</span>
      {!d.selected && <p className="caption" style={{ margin: 0 }}>Pick a chat to see its recommendations.</p>}
      {d.selected && !p && (d.panel.state === "unavailable" || d.panel.state === "error") && <Unavailable what="The Agent Brief" unavailable={d.panel.state === "unavailable"} error={d.panel.error} />}
      {d.selected && p && lines.length === 0 && <p className="caption" style={{ margin: 0 }}>No brief for this chat yet. It appears once the customer says what they need.</p>}
      {lines.length > 0 && (
        <ul className="dc-gold">
          {lines.map((l) => (
            <li key={l.key} data-tone={l.tone} data-gold={l.key}>
              <span className="k">{l.label}{l.tag && <StatusPill tone={l.tone}>{l.tag}</StatusPill>}</span>
              <strong style={{ color: "var(--ink)" }}>{l.value}</strong>
              {l.detail && <span className="caption">{l.detail}</span>}
              {l.steps && l.steps.length > 0 && <ol className="dc-list" style={{ fontSize: 13.5 }}>{l.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ApiPanel({ d }: { d: Demo }) {
  const h = d.health.data;
  const t = h ? healthTables(h) : null;
  return (
    <section className="q-panel" aria-label="API Execution Status">
      <div className="dc-head">
        <h2>API Execution Status</h2>
        {h && <span className="caption">Last {Math.round(h.windowSec / 60)} min · {timeLabelSeconds(h.generatedAt)}</span>}
      </div>
      {d.trace.id && <TracePanel d={d} />}
      {!h && d.health.state === "unavailable" && <Unavailable what="API execution status" unavailable />}
      {!h && d.health.state === "error" && <Unavailable what="API execution status" unavailable={false} error={d.health.error} />}
      {!h && (d.health.state === "loading" || d.health.state === "idle") && <p className="caption" style={{ margin: 0 }}>Loading…</p>}
      {t && (
        <>
          <table className="q-tbl dc-tbl">
            <thead><tr><th>Route</th><th className="q-num">Calls</th><th className="q-num">Errors</th><th className="q-num">P50</th><th className="q-num">P95</th></tr></thead>
            <tbody>
              {t.routes.length === 0 && <tr><td colSpan={5} className="caption">No requests in the window yet.</td></tr>}
              {t.routes.map((r) => (
                <tr key={`${r.method} ${r.route}`}>
                  <td className="dc-route">{r.method} {r.route}</td>
                  <td className="q-num">{r.count}</td>
                  <td className="q-num"><StatusPill tone={routeTone(r)}>{String(r.errors)}</StatusPill></td>
                  <td className="q-num">{msLabel(r.p50Ms)}</td>
                  <td className="q-num">{msLabel(r.p95Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {t.ai.length > 0 && (
            <table className="q-tbl dc-tbl">
              <thead><tr><th>AI Task</th><th className="q-num">Calls</th><th className="q-num">P95</th><th className="q-num">Cost</th></tr></thead>
              <tbody>
                {t.ai.map((a) => (
                  <tr key={`${a.task} ${a.provider}`}>
                    <td>{a.task}<span className="caption"> · {a.provider}</span></td>
                    <td className="q-num">{a.calls}{a.failures ? ` (${a.failures} failed)` : ""}</td>
                    <td className="q-num">{msLabel(a.p95Ms)}</td>
                    <td className="q-num">RM {a.costRm.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

function TracePanel({ d }: { d: Demo }) {
  const tr = d.trace;
  return (
    <div className="q-change" data-trace={tr.id}>
      <div className="dc-head">
        <strong style={{ flex: 1 }}>Trace <span className="dc-route">{shortId(tr.id, 16)}</span></strong>
        <Button variant="ghost" onClick={d.closeTrace} style={{ minHeight: 32, padding: "0 8px" }}>Close</Button>
      </div>
      {tr.state === "loading" && <span className="caption">Loading…</span>}
      {tr.state === "unavailable" && <span className="caption">Not available yet. The trace route is not in the API yet.</span>}
      {tr.state === "error" && <span className="caption">{tr.error}</span>}
      {tr.data && (
        <ol className="dc-list" style={{ fontSize: 13 }}>
          {tr.data.items.length === 0 && <li>No rows for this id.</li>}
          {tr.data.items.map((i, n) => <li key={n}>{timeLabelSeconds(i.at)} · {i.summary}{i.latencyMs !== null ? ` · ${msLabel(i.latencyMs)}` : ""}</li>)}
        </ol>
      )}
    </div>
  );
}
