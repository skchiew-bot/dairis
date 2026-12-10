import type { EffortBreakdown } from "@dairis/contracts";
import { EFFORT_COLOUR, EFFORT_LABEL, effortLanes, effortSummary, elapsedLabel, partWidths, type EffortKey, type EffortPart } from "./monitoringView";

function Lane({ parts, scale, height }: { parts: EffortPart[]; scale: number; height: number }) {
  const shown = partWidths(parts, scale);
  return (
    <span className="mon-lane" style={{ height }}>
      {shown.map(({ part, pct }) => (
        <span key={part.key} className="mon-seg" data-part={part.key} title={`${part.label} ${elapsedLabel(part.sec)}`}
          style={{ width: `calc(${pct}% - 2px)`, background: part.colour, borderRadius: Math.min(4, height / 2) }} />
      ))}
    </span>
  );
}

/**
 * Effort to Resolution as two thin stacked lanes on one scale: handling (active, inactive focus) over waiting
 * (queue, customer waiting, internal dependency, waiting on customer). `scale` is shared by every bar in a table so rows compare.
 */
export function EffortBar({ effort, scale, size = "mini" }: { effort: EffortBreakdown; scale: number; size?: "mini" | "large" }) {
  const l = effortLanes(effort);
  const h = size === "large" ? 14 : 6;
  if (size === "mini") {
    return (
      <span role="img" aria-label={effortSummary(effort)} className="mon-bar">
        <Lane parts={l.handling} scale={scale} height={h} />
        <Lane parts={l.waiting} scale={scale} height={h} />
      </span>
    );
  }
  return (
    <div role="img" aria-label={effortSummary(effort)} className="mon-bar-large">
      <span className="mon-lane-name">Handling</span><Lane parts={l.handling} scale={scale} height={h} />
      <span className="mon-lane-name">Waiting</span><Lane parts={l.waiting} scale={scale} height={h} />
    </div>
  );
}

const ORDER: EffortKey[] = ["active", "inactive", "queue", "agent", "internal", "external", "customer"];

/** The key for the bar: a swatch beside each name, text in the text colour. */
export function EffortLegend() {
  return (
    <span className="caption mon-legend">
      {ORDER.map((k) => (
        <span key={k}><span aria-hidden="true" className="mon-swatch" style={{ background: EFFORT_COLOUR[k] }} />{EFFORT_LABEL[k]}</span>
      ))}
    </span>
  );
}
