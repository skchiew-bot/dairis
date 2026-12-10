import { useEffect, useRef } from "react";
import type { InteractionEffort, InteractionEffortDetail, StruggleAssessment } from "@dairis/contracts";
import type { ChatDetailT } from "../../api/types";
import { useActivityCollector } from "../../activity/useActivityCollector";
import { Button, StatusPill, Tabs } from "../../ui";
import { ChannelIcon } from "../workbench/icons";
import { buildTranscript } from "../workbench/transcript";
import { StateMessage } from "../workbench/StateMessage";
import { timeLabel, type Loadable } from "../shared/load";
import { EffortBar, EffortLegend } from "./EffortBar";
import { FocusTimeline } from "./FocusTimeline";
import { CHANNEL_LABEL, effortRows, effortScale, elapsedLabel, liveSeconds, pendingPill, pendingTone, secondsBetween, struggleView } from "./monitoringView";

type Props = {
  row: InteractionEffort | null;
  detail: Loadable<InteractionEffortDetail>;
  scope: "team" | "self";
  generatedAt: string;
  lookInOpen: boolean;
  onLookIn: (open: boolean) => void;
  transcript: Loadable<ChatDetailT>;
  now: number;
  onClose: () => void;
};

const KIND_LABEL: Record<string, string> = { time: "Time", conversation: "Conversation", quality: "Quality", workload: "Workload" };

/** Struggle signals with their evidence. The likely cause and the lead note are the Team Lead's; the caveat is always shown. */
function Struggle({ s, scope, now }: { s: StruggleAssessment; scope: "team" | "self"; now: number }) {
  const pill = struggleView(s.level);
  return (
    <section className="mon-section" aria-label="Struggle Signals">
      <h3 style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        Struggle Signals
        {pill ? <StatusPill tone={pill.tone} blink={pill.blink}>{pill.label}</StatusPill> : <StatusPill tone="ok">No Concern</StatusPill>}
        {s.since && <span className="caption" style={{ fontWeight: 400, fontVariantNumeric: "tabular-nums" }}>Since {timeLabel(s.since)} · {elapsedLabel(secondsBetween(s.since, now))}</span>}
      </h3>
      {scope === "team" && s.likelyCauseLabel && (
        <div className="mon-cause">
          <span><strong>Likely Cause</strong> · {s.likelyCauseLabel}</span>
          <span className="caption">A hypothesis for the Team Lead, never a verdict</span>
        </div>
      )}
      {scope === "team" && s.leadNote && <p style={{ margin: 0 }}>{s.leadNote}</p>}
      {s.signals.length > 0 ? (
        <ul className="mon-signals">
          {s.signals.map((g) => (
            <li key={g.code} data-signal={g.code}>
              <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><strong>{g.label}</strong><StatusPill tone="neutral">{KIND_LABEL[g.kind] ?? g.kind}</StatusPill></span>
              <span>{g.evidence}</span>
            </li>
          ))}
        </ul>
      ) : <p className="caption" style={{ margin: 0 }}>No signals right now.</p>}
      <p className="caption" data-caveat style={{ margin: 0 }}>{s.caveat}</p>
    </section>
  );
}

function Effort({ d }: { d: InteractionEffort }) {
  return (
    <section className="mon-section" aria-label="Effort to Resolution">
      <h3>Effort to Resolution <span style={{ fontVariantNumeric: "tabular-nums", marginLeft: 6 }}>{elapsedLabel(d.effort.effortSec)}</span></h3>
      <EffortBar effort={d.effort} scale={effortScale([d.effort])} size="large" />
      <EffortLegend />
      <div className="wa-scroll">
        <table className="q-tbl wa-tbl">
          <thead><tr><th>Figure</th><th className="q-num">Time</th><th>What It Means</th></tr></thead>
          <tbody>
            {effortRows(d.effort).map((r) => (
              <tr key={r.key} data-figure={r.key}>
                <td>{r.colour && <span aria-hidden="true" className="mon-swatch" style={{ background: r.colour }} />}{r.label}</td>
                <td className="q-num">{r.value}</td>
                <td className="wrap">{r.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Look In: the transcript, read only. While it is open the Team Lead's focus counts as escalation effort on this chat. */
function LookIn({ chatId, transcript }: { chatId: string; transcript: Loadable<ChatDetailT> }) {
  const root = useRef<HTMLDivElement>(null);
  useActivityCollector({ surface: "monitoring", chatId, draftEmpty: true, root });
  const t = transcript.data;
  return (
    <div ref={root} className="mon-lookin" data-look-in={chatId}>
      <div role="note" className="mon-readonly">Read only · Your time here counts as escalation effort on this chat</div>
      {!t && (transcript.state === "loading" || transcript.state === "idle") && <StateMessage kind="loading" title="Loading the Transcript" />}
      {!t && transcript.state === "unavailable" && <StateMessage kind="empty" title="Transcript Not Available" text="The chat is not available from the API yet." />}
      {!t && transcript.state === "error" && <StateMessage kind="error" title="Could Not Load the Transcript" text={transcript.error} />}
      {t && (
        <ol className="mon-transcript" aria-label="Transcript">
          {t.messages.length === 0 && <li className="caption">No messages yet.</li>}
          {buildTranscript(t.messages).map((e) => {
            if (e.kind === "verification") return <li key={e.id} className="mon-msg mon-msg-note"><span className="caption">{timeLabel(e.sentAt)} · Identity checks answered: {e.checks.join(", ")}</span></li>;
            const m = e.message;
            const who = e.kind === "customer" ? t.customer.nameMasked : e.kind === "agent" ? "Agent" : m.customerFacing ? "Airis" : "Airis note for the agent";
            return (
              <li key={m.id} className={`mon-msg mon-msg-${e.kind}`}>
                <span className="caption">{who} · {timeLabel(m.sentAt)}</span>
                <span style={{ whiteSpace: "pre-wrap" }}>{m.text}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/**
 * The interaction drawer: the focus timeline, the effort breakdown and the struggle evidence from GET /v1/monitoring/chats/{id}.
 * A Team Lead also gets Look In. Escape or the backdrop closes it.
 */
export function InteractionDrawer({ row, detail, scope, generatedAt, lookInOpen, onLookIn, transcript, now, onClose }: Props) {
  const d: InteractionEffort | null = detail.data ?? row;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  const team = scope === "team";
  const tab = team && lookInOpen ? "look" : "effort";
  const pill = d ? struggleView(d.struggle.level) : null;
  const elapsed = d ? liveSeconds(d.effort.elapsedSec, generatedAt, now, d.status !== "ended") : 0;

  return (
    <>
      <div className="mon-backdrop" onClick={onClose} aria-hidden="true" />
      <aside role="dialog" aria-modal="true" aria-labelledby="mon-drawer-title" className="mon-drawer">
        <header className="mon-drawer-head">
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
              <h2 id="mon-drawer-title" ref={heading} tabIndex={-1} style={{ margin: 0, outline: "none" }}>{d?.customerName ?? "Interaction"}</h2>
              {d && (
                <span className="caption" style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontVariantNumeric: "tabular-nums" }}>
                  <ChannelIcon channel={d.channel} size={13} />{CHANNEL_LABEL[d.channel]} · {d.agentName ? `Assigned to ${d.agentName}` : "Not assigned"} · Elapsed {elapsedLabel(elapsed)}
                </span>
              )}
              {d && (
                <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <StatusPill tone={pendingTone(d)}>{pendingPill(d)}</StatusPill>
                  {pill && <StatusPill tone={pill.tone} blink={pill.blink}>{pill.label}</StatusPill>}
                </span>
              )}
            </div>
            <Button variant="secondary" onClick={onClose} style={{ borderRadius: 999, padding: "0 16px", flex: "none" }}>Close</Button>
          </div>
          {team && <Tabs label="Interaction Views" tabs={[{ id: "effort", label: "Focus and Effort" }, { id: "look", label: "Look In" }]} value={tab} onChange={(id) => onLookIn(id === "look")} />}
        </header>
        <div className="mon-drawer-body">
          {tab === "look" && d && <LookIn chatId={d.chatId} transcript={transcript} />}
          {tab === "effort" && (
            <>
              {!detail.data && (detail.state === "loading" || detail.state === "idle") && <StateMessage kind="loading" title="Loading the Interaction" />}
              {!detail.data && detail.state === "unavailable" && <StateMessage kind="empty" title="Detail Not Available Yet" text="The interaction detail is not available from the API yet." />}
              {!detail.data && detail.state === "error" && <StateMessage kind="error" title="Could Not Load the Interaction" text={detail.error} />}
              {detail.data && (
                <section className="mon-section" aria-label="Focus Timeline">
                  <h3>Focus Timeline</h3>
                  <span className="caption">Focus is observed: the chat was on screen. A solid session sent a reply.</span>
                  <FocusTimeline detail={detail.data} now={now} />
                </section>
              )}
              {d && <Effort d={d} />}
              {d && <Struggle s={d.struggle} scope={scope} now={now} />}
            </>
          )}
        </div>
      </aside>
    </>
  );
}
