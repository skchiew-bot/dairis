import type { ChatDetailT } from "../../api/types";
import { timeLabel } from "../shared/load";
import { TurnArrow } from "./TurnArrow";

type Side = "agent" | "customer" | "internal" | "external";
const LABEL: Record<Side, string> = { agent: "Waiting for Agent", customer: "Waiting for Customer", internal: "Waiting for Internal Team", external: "Waiting for External Party" };
const OTHER: Record<Side, Side> = { agent: "customer", customer: "agent", internal: "agent", external: "agent" };

/**
 * Waiting for Agent / Waiting for Customer (docs/waiting-switch.md). One toggle button in the composer row, left of Send. It shows the
 * API's `waitingOn`; a click asks the API for the other side. Nothing here works out whose turn it is.
 */
export function WaitingToggle({ waitingOn, busy, onSet }: { waitingOn: ChatDetailT["waitingOn"]; busy: boolean; onSet: (on: Side) => void }) {
  if (!waitingOn) return null;
  const agent = waitingOn === "agent";
  return (
    <button type="button" data-waiting-toggle={waitingOn} aria-label={LABEL[waitingOn]} title={`Switch to ${LABEL[OTHER[waitingOn]]}`} aria-busy={busy || undefined} aria-disabled={busy}
      onClick={() => { if (!busy) onSet(OTHER[waitingOn]); }}
      style={{ flex: "none", display: "inline-flex", alignItems: "center", gap: 8, minHeight: 44, boxSizing: "border-box", borderRadius: 999, padding: "0 20px 0 12px", fontFamily: "inherit", fontSize: 15, fontWeight: 600, whiteSpace: "nowrap", cursor: busy ? "default" : "pointer", opacity: busy ? 0.7 : 1, border: `1.5px solid ${agent ? "var(--purple)" : "#C9C9D1"}`, background: agent ? "var(--purple)" : "#E3E3E8", color: agent ? "#fff" : "var(--ink)" }}>
      <span aria-hidden="true" style={{ display: "inline-flex" }}><TurnArrow waitingOn={waitingOn} size={18} /></span>
      {LABEL[waitingOn]}
    </button>
  );
}

/** The small caption and the API's note, shown beside the composer buttons. */
export function WaitingCaption({ setAt, note }: { setAt: string | null; note: string | null }) {
  if (!setAt && !note) return null;
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {setAt && <span data-waiting-caption style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{`Set by you at ${timeLabel(setAt)} · Until the next message`}</span>}
      {note && <span role="alert" style={{ fontSize: 12.5, color: "var(--status-watch-ink)" }}>{note}</span>}
    </span>
  );
}
