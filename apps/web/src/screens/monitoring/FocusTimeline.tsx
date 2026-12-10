import { useId } from "react";
import type { FocusEndReason, InteractionEffortDetail } from "@dairis/contracts";
import { timeLabelSeconds } from "../shared/load";
import { EFFORT_COLOUR, EFFORT_LABEL, elapsedLabel } from "./monitoringView";
import { timelineModel } from "./timeline";

const W = 580;
const LABEL_W = 118;
const PLOT_X = LABEL_W;
const PLOT_W = W - LABEL_W - 14;
const LANE_H = 30;
const BAR_H = 14;
const AXIS_H = 24;
/** Room above the lanes for the Now label. */
const TOP = 16;
const REPLIED = EFFORT_COLOUR.active;
const SILENT = EFFORT_COLOUR.inactive;

const END_REASON: Record<FocusEndReason, string> = {
  switched: "Switched to another chat",
  cleared: "Closed the chat view",
  app_hidden: "App hidden",
  window_blur: "Left the window",
  stale: "Went quiet",
  chat_closed: "Chat closed",
  open: "Still open",
};
const SURFACE: Record<string, string> = { workbench: "Workbench", monitoring: "Look In" };
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The focus timeline: one lane per person (sessions with a reply solid purple, without a reply light purple and hatched),
 * the chat's waits in a lane beneath, and a time axis in Kuala Lumpur time. Every mark has a tooltip and keyboard focus,
 * and the same sessions are listed in a table below.
 */
export function FocusTimeline({ detail, now }: { detail: InteractionEffortDetail; now: number }) {
  const hatch = `mon-hatch-${useId().replace(/:/g, "")}`;
  const m = timelineModel(detail, now, PLOT_W);
  if (m.empty) return <p className="caption" style={{ margin: 0 }}>No focus sessions or waits recorded for this interaction yet.</p>;
  const rows = m.lanes.length + 1;
  const plotBottom = TOP + rows * LANE_H;
  const H = plotBottom + AXIS_H;
  const laneY = (i: number) => TOP + i * LANE_H;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="group" aria-label="Focus timeline: sessions by person, waits beneath" style={{ display: "block", fontFamily: "inherit" }}>
        <defs>
          <pattern id={hatch} patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
            <rect width="6" height="6" fill={SILENT} />
            <line x1="0" y1="0" x2="0" y2="6" stroke={REPLIED} strokeWidth="1.6" strokeOpacity="0.5" />
          </pattern>
        </defs>
        {m.ticks.map((t) => (
          <g key={`${t.x}-${t.label}`}>
            <line x1={PLOT_X + t.x} x2={PLOT_X + t.x} y1={TOP} y2={plotBottom} stroke="#ECECEE" strokeWidth="1" />
            <text x={PLOT_X + t.x} y={plotBottom + 16} textAnchor="middle" fontSize="11.5" fill="var(--ink-muted)" style={{ fontVariantNumeric: "tabular-nums" }}>{t.label}</text>
          </g>
        ))}
        <line x1={PLOT_X} x2={PLOT_X + PLOT_W} y1={plotBottom} y2={plotBottom} stroke="var(--line)" strokeWidth="1" />
        {m.lanes.map((lane, i) => (
          <g key={lane.personId} data-lane={lane.personId}>
            <text x={0} y={laneY(i) + 13} fontSize="13" fontWeight="700" fill="var(--ink)">{clip(lane.name, 15)}</text>
            <text x={0} y={laneY(i) + 26} fontSize="11.5" fill="var(--ink-muted)">{clip(lane.role, 18)}</text>
            {lane.sessions.map((s) => (
              <g key={s.id} className="mon-tl-mark" tabIndex={0} role="img" aria-label={s.label} data-responded={s.responded}>
                <title>{s.label}</title>
                <rect x={PLOT_X + s.x} y={laneY(i) + (LANE_H - BAR_H) / 2} width={s.w} height={BAR_H} rx={Math.min(3, s.w / 2)} fill={s.responded ? REPLIED : `url(#${hatch})`} />
              </g>
            ))}
          </g>
        ))}
        <g data-lane="waits">
          <text x={0} y={laneY(m.lanes.length) + 19} fontSize="13" fontWeight="700" fill="var(--ink)">Waits</text>
          {m.waits.map((w) => (
            <g key={w.key} className="mon-tl-mark" tabIndex={0} role="img" aria-label={w.label}>
              <title>{w.label}</title>
              <rect x={PLOT_X + w.x} y={laneY(m.lanes.length) + (LANE_H - BAR_H) / 2} width={w.w} height={BAR_H} rx={Math.min(3, w.w / 2)} fill={w.colour} />
            </g>
          ))}
        </g>
        {m.nowX !== null && (
          <g aria-hidden="true">
            <line x1={PLOT_X + m.nowX} x2={PLOT_X + m.nowX} y1={TOP - 2} y2={plotBottom} stroke="var(--ink-muted)" strokeWidth="1" />
            <text x={PLOT_X + m.nowX} y={TOP - 5} textAnchor="end" fontSize="11" fill="var(--ink-muted)">Now</text>
          </g>
        )}
      </svg>
      <span className="caption mon-legend">
        <span><span aria-hidden="true" className="mon-swatch" style={{ background: REPLIED }} />Session with a reply</span>
        <span><span aria-hidden="true" className="mon-swatch mon-swatch-hatch" />Session without a reply</span>
        {(["queue", "agent", "internal", "external", "customer"] as const).map((k) => (
          <span key={k}><span aria-hidden="true" className="mon-swatch" style={{ background: EFFORT_COLOUR[k] }} />{EFFORT_LABEL[k]}</span>
        ))}
      </span>
      <details>
        <summary style={{ fontWeight: 600, cursor: "pointer", fontSize: 14 }}>Show Sessions as a Table</summary>
        <div className="wa-scroll">
          <table className="q-tbl wa-tbl">
            <thead><tr><th>Person</th><th>Where</th><th>Start</th><th>End</th><th className="q-num">Focus</th><th className="q-num">Active</th><th>Reply</th><th>Ended By</th></tr></thead>
            <tbody>
              {detail.timeline.map((s) => (
                <tr key={s.id}>
                  <td>{s.personName} · {s.role}</td><td>{SURFACE[s.surface] ?? s.surface}</td>
                  <td>{timeLabelSeconds(s.startedAt)}</td><td>{s.endedAt ? timeLabelSeconds(s.endedAt) : "Now"}</td>
                  <td className="q-num">{elapsedLabel(s.focusSec)}</td><td className="q-num">{elapsedLabel(s.activeSec)}</td>
                  <td>{s.responded ? "Replied" : "No reply"}</td><td>{END_REASON[s.endReason]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
