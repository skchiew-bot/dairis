import type { ChatSummaryT } from "../../api/types";

/**
 * The turn arrow: a small round icon. Down in a pastel purple circle when the chat waits on the agent, up in a grey circle
 * when it waits on the customer. The API's `waitingOn` picks it; nothing here works out whose turn it is.
 * Only the glyph moves (see workbench.css).
 */
export const TURN_LABEL = { agent: "Waiting on you", customer: "Waiting on customer", internal: "Waiting on an internal team", external: "Waiting on an external party" } as const;

/** The inbox row adds this when the agent set the turn by hand. */
export const SET_BY_AGENT = " · Set by agent";

export function TurnArrow({ waitingOn, size = 18, setByAgent = false }: { waitingOn: ChatSummaryT["waitingOn"]; size?: number; setByAgent?: boolean }) {
  if (!waitingOn) return null;
  const down = waitingOn === "agent";
  const label = TURN_LABEL[waitingOn] + (setByAgent ? SET_BY_AGENT : "");
  return (
    <span data-turn={waitingOn} role="img" aria-label={label} title={label} style={{ flex: "none", display: "inline-flex", width: size, height: size, lineHeight: 0 }}>
      <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 18 18">
        <circle cx="9" cy="9" r="9" fill={down ? "#E6E0FA" : "#E3E3E8"} />
        <g className={`wb-turn-glyph wb-turn-${down ? "down" : "up"}`} fill="none" stroke={down ? "#5D3FD3" : "#58595B"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {down ? <path d="M9 4.5v8M5.5 9.2 9 12.7l3.5-3.5" /> : <path d="M9 13.5v-8M5.5 8.8 9 5.3l3.5 3.5" />}
        </g>
      </svg>
    </span>
  );
}
