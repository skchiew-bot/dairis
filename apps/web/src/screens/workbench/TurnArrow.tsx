import type { PendingSource } from "@dairis/contracts";
import type { ChatSummaryT } from "../../api/types";
import { PARTY_STYLE, TURN_LABEL as LABELS, turnLabel } from "./pendingView";

/**
 * The turn arrow: a small round icon. Down in a pastel purple circle when the chat waits on the agent, up in a grey circle
 * when it waits on the customer. A dependency has its own glyph and colour, matching Agent Monitoring's wait colours:
 * two arrows passing in pastel orange for an internal team, an arrow leaving a box in pastel pink for an external party.
 * The API's `waitingOn` picks it; nothing here works out whose turn it is. Only the glyph moves (see workbench.css).
 */
export const TURN_LABEL = LABELS;

/** The inbox row adds this when the agent set the turn by hand. */
export const SET_BY_AGENT = " · Set by agent";

export function TurnArrow({ waitingOn, size = 18, setByAgent = false, source = null, note = null, decorative = false }: {
  waitingOn: ChatSummaryT["waitingOn"]; size?: number; setByAgent?: boolean; source?: PendingSource | null; note?: string | null;
  /** Inside a control that already names the party: no role or name of its own. */
  decorative?: boolean;
}) {
  if (!waitingOn) return null;
  const st = PARTY_STYLE[waitingOn];
  const label = turnLabel(waitingOn, { setByAgent, source, note });
  const glyph = waitingOn === "agent" ? { cls: "wb-turn-down", d: "M9 4.5v8M5.5 9.2 9 12.7l3.5-3.5" }
    : waitingOn === "customer" ? { cls: "wb-turn-up", d: "M9 13.5v-8M5.5 8.8 9 5.3l3.5 3.5" }
    : waitingOn === "internal" ? { cls: "wb-turn-side", d: "M5 7h8M10.6 4.6 13 7l-2.4 2.4M13 11H5M7.4 8.6 5 11l2.4 2.4" }
    : { cls: "wb-turn-out", d: "M8 5.5H5.5v7h7V10M9.5 4.5h4v4M13.5 4.5 8.5 9.5" };
  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": label, title: label };
  return (
    <span data-turn={waitingOn} {...a11y} style={{ flex: "none", display: "inline-flex", width: size, height: size, lineHeight: 0 }}>
      <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 18 18">
        <circle cx="9" cy="9" r="9" fill={st.circle} />
        <g className={`wb-turn-glyph ${glyph.cls}`} fill="none" stroke={st.glyph} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d={glyph.d} />
        </g>
      </svg>
    </span>
  );
}
