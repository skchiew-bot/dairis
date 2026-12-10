import { useEffect, useState, type ReactNode } from "react";
import type { ChatSummaryT } from "../../api/types";
import { StatusPill, sentenceCase, titleCase } from "../../ui";
import { ChannelIcon, Chevron, Search, Sparkle, channelName } from "./icons";
import { StateMessage } from "./StateMessage";
import { emotionTone } from "./tone";
import { MoodAvatar } from "./MoodAvatar";
import { waitLabel, waitShort } from "./waitLabel";
import { REPLY_HINT, replyBrief } from "./replyLabel";
import { TurnArrow } from "./TurnArrow";
import { PARTY_STYLE, dependencyLine, isDependency, showsWaitTimer } from "./pendingView";
import { burstNote } from "./activityView";
import { timeLabel } from "../shared/load";
import { useSession } from "../../api/session";

export const initialsOf = (name: string) => {
  const parts = name.split(/\s+/).map((p) => p.replace(/[^A-Za-z]/g, "")).filter(Boolean);
  if (!parts.length) return "··";
  return ((parts[0][0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
};

/** Message and audit times: the same Kuala Lumpur 12-hour format as the inbox ("9:00 pm"), so the two never disagree. */
export const clock = (iso: string) => timeLabel(iso);

type SectionDef = { key: string; label: string; empty: string; icon: ReactNode; match: (c: ChatSummaryT, agentId: string) => boolean };

/** Sections follow the API's `section` field. Queued chats (no agent yet) wait in Kept Warm By AI. */
const dot = (c: string) => <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "50%", background: c, flex: "none" }} />;
const SECTIONS: SectionDef[] = [
  { key: "active", label: "Active Chats", empty: "No active chats.", icon: dot("#7FD6A4"), match: (c) => !c.queued && c.section === "active" },
  { key: "warm", label: "Kept Warm by AI", empty: "No chats kept warm.", icon: <Sparkle size={13} />, match: (c) => c.queued || (c.section === "warm" && c.agentId !== null) },
  { key: "pulse", label: "Pulse Check", empty: "No chats waiting on a customer.", icon: dot("#F2C14E"), match: (c) => !c.queued && c.section === "pulse" },
  { key: "ended", label: "Ended Chats", empty: "No ended chats yet.", icon: dot("#B7B3D6"), match: (c) => c.section === "ended" },
];

const metaFor = (c: ChatSummaryT, key: string): string | null => {
  if (key === "warm") return "Kept warm by Airis · Waiting for a free slot";
  if (key === "pulse") return "Waiting for customer";
  if (key === "ended") return "Chat ended";
  return null;
};

/** m:ss from a number of seconds. */
export const mmss = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.max(0, Math.floor(seconds)) % 60).padStart(2, "0")}`;
const secondsSince = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
/** The face column: the 42 px face tile plus its 3 px border each side. Fixed, so every name starts at the same place. */
const FACE_COL = 48;
/** The inbox face is 52 px tall. The drawn face starts 29.6% down its picture (40 of 135 px in every mood still), so the row lifts it by that much, less the name's own top space, to put the face level with the name. */
const FACE_H = 52;
const FACE_LIFT = -Math.round(FACE_H * (40 / 135)) + 2;
/** The channel pill's height (StatusPill: 20 px line plus 2 px above and below); the unread badge matches it. */
const PILL_H = 24;
const secondsUntil = (iso: string, now: number) => Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));

/** The clock, ticking each second. `active` false stops the timer (the send pause line only ticks while a pause shows). */
export function useNow(active = true) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** Under the face: the m:ss counter while the chat waits on the agent; the amber pill from overdue on. The level is the API's. */
function WaitTimer({ c, on }: { c: ChatSummaryT; on: boolean }) {
  const now = useNow();
  if (!showsWaitTimer(c.waitingOn) || !c.waitingSince) return null;
  const secs = secondsSince(c.waitingSince, now);
  return (
    <span data-wait-timer data-level={c.waitLevel ?? "ok"} style={{ display: "flex", justifyContent: "center", fontSize: 13, color: on ? "#fff" : "var(--on-chrome-2)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
      {c.waitLevel === "overdue" ? <span className="wb-wait-overdue">{waitShort(secs)}</span>
        : c.waitLevel === "critical" ? <span className="blink-amber wb-wait-critical">{waitShort(secs)}</span>
        : mmss(secs)}
    </span>
  );
}

/**
 * 5.4: a chat waiting on an internal team or an external party names it, with a dot in the party's colour and the time it has
 * waited. The level is the API's, counted with dependencyAlertMin; amber from overdue on, as the agent timer.
 */
function DependencyLine({ c, on }: { c: ChatSummaryT; on: boolean }) {
  const now = useNow(isDependency(c.waitingOn) && !!c.waitingSince);
  if (!isDependency(c.waitingOn)) return null;
  const text = dependencyLine(c.waitingOn, c.waitingNote) ?? "";
  const secs = c.waitingSince ? secondsSince(c.waitingSince, now) : null;
  const s = PARTY_STYLE[c.waitingOn];
  return (
    <span data-pending-note={c.waitingOn} title={text} style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, fontSize: 13, fontWeight: 600, color: on ? "#fff" : "var(--on-chrome-2)" }}>
      <span aria-hidden="true" style={{ flex: "none", width: 8, height: 8, borderRadius: "50%", background: s.circle, boxShadow: `0 0 0 2px ${s.line}` }} />
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
      {secs !== null && (
        <span data-dependency-wait data-level={c.waitLevel ?? "ok"} style={{ flex: "none", fontVariantNumeric: "tabular-nums" }}>
          {c.waitLevel === "overdue" ? <span className="wb-wait-overdue">{waitShort(secs)}</span>
            : c.waitLevel === "critical" ? <span className="blink-amber wb-wait-critical">{waitShort(secs)}</span>
            : `· ${mmss(secs)}`}
        </span>
      )}
    </span>
  );
}

/**
 * The row's bottom line, on chats waiting on the customer once reminders have started: the reminder count and the countdown
 * from the API's timestamps. The turn arrow before the name says whose turn it is; the reply speed follows the name. No reminder, no line.
 */
function WaitStatus({ c, on }: { c: ChatSummaryT; on: boolean }) {
  const now = useNow();
  const r = c.waitingOn === "customer" ? c.reminders : null;
  if (!r || r.sent === 0) return null;
  const reminder = `Reminder ${r.sent} of ${r.of}${r.closesAt ? ` · Closes in ${mmss(secondsUntil(r.closesAt, now))}` : ""}`;
  return (
    <span data-wait={c.waitingOn} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 13, color: on ? "#fff" : "var(--on-chrome-2)" }}>
      <span data-reminder style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{reminder}</span>
    </span>
  );
}

export function Inbox({ chats, error, notice = null, onRetry, selectedId, onSelect, agentId, maxSlots, usedSlots }: { chats: ChatSummaryT[] | null; error: string | null; notice?: string | null; onRetry: () => void; selectedId: string | null; onSelect: (id: string) => void; agentId: string; maxSlots: number; usedSlots: number }) {
  const [query, setQuery] = useState("");
  const live = useSession()?.world === "ewallet";
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const q = query.trim().toLowerCase();
  const shown = (chats ?? []).filter((c) => !q || c.customerName.toLowerCase().includes(q));
  return (
    <nav aria-label="My chats" className="wb-col on-dark" style={{ background: "var(--chrome)", color: "var(--on-chrome)", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "14px 14px 8px", display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0, fontSize: 20, lineHeight: "26px", color: "var(--on-chrome)" }}>My Chats</h1>
        <span style={{ color: "var(--on-chrome-3)", fontSize: 12.5, fontWeight: 600 }}>{sentenceCase(`Using ${usedSlots} of ${maxSlots} chat slots`)}</span>
      </div>
      {live && <div data-testid="queue-label" style={{ margin: "-4px 14px 8px", color: "var(--on-chrome-2)", fontSize: 13, fontWeight: 600 }}>Sutera Pay Care</div>}
      {live && notice && <div role="status" data-testid="live-notice" style={{ margin: "0 14px 10px", padding: "8px 10px", border: "1px solid var(--chrome-line)", borderRadius: 8, background: "var(--chrome-2)", color: "var(--on-chrome)", fontSize: 13, lineHeight: "18px" }}>{notice}</div>}
      <label style={{ margin: "0 14px 10px", display: "flex", alignItems: "center", gap: 8, background: "var(--chrome-2)", border: "1px solid var(--chrome-line)", borderRadius: 10, padding: "0 12px", color: "var(--on-chrome-3)" }}>
        <Search />
        <input className="wb-search" aria-label="Search name or number" placeholder="Search name or number" value={query} onChange={(e) => setQuery(e.target.value)}
          style={{ flex: 1, minWidth: 0, border: 0, background: "transparent", padding: "9px 0", color: "var(--on-chrome)", fontSize: 14, fontFamily: "inherit", outline: "none" }} />
      </label>
      {chats === null && !error && <StateMessage dark kind="loading" title="Loading Chats" text="One moment." />}
      {chats === null && error && <StateMessage dark kind="error" title="Could Not Load Chats" text="The Airis API did not answer." onRetry={onRetry} />}
      {chats !== null && SECTIONS.map((s) => {
        const rows = shown.filter((c) => s.match(c, agentId));
        const open = !collapsed[s.key];
        return (
          <div key={s.key}>
            <button type="button" aria-expanded={open} aria-controls={`inbox-${s.key}`} onClick={() => setCollapsed({ ...collapsed, [s.key]: open })}
              style={{ width: "100%", minHeight: 44, display: "flex", alignItems: "center", gap: 8, border: 0, borderTop: "1px solid var(--chrome-line)", padding: "0 14px", fontWeight: 700, fontSize: 15, background: "var(--chrome-2)", color: "var(--on-chrome)", textAlign: "left" }}>
              {s.icon}
              <span style={{ flex: 1 }}>{titleCase(s.label)} ({rows.length})</span>
              <Chevron open={open} />
            </button>
            {open && (
              <div id={`inbox-${s.key}`}>
                {rows.length === 0 && <div style={{ padding: "12px 14px", color: "var(--on-chrome-3)", fontSize: 14 }}>{s.empty}</div>}
                {rows.map((c) => {
                  const on = c.id === selectedId;
                  const meta = c.waitingOn ? null : metaFor(c, s.key);
                  const sub = on ? "#F2F0FF" : "var(--on-chrome-2)";
                  return (
                    <button key={c.id} type="button" data-chat-id={c.id} aria-pressed={on} onClick={() => onSelect(c.id)} className={on ? "wb-row wb-row-on" : "wb-row"}
                      style={{ width: "100%", textAlign: "left", border: 0, borderBottom: "1px solid var(--chrome-line)", padding: "11px 14px", display: "grid", gridTemplateColumns: `${FACE_COL}px minmax(0, 1fr)`, columnGap: 10, rowGap: 5, alignItems: "start", fontSize: 14, background: on ? "var(--purple)" : "transparent", color: "var(--on-chrome)" }}>
                      {/* Rows 1-2: the face, lifted by its see-through top so the drawn face starts level with the name. */}
                      <span style={{ gridColumn: 1, gridRow: "1 / span 2", display: "flex", justifyContent: "center", marginTop: FACE_LIFT }}>
                        <MoodAvatar key={c.id} chatId={c.id} emotion={c.emotion} height={FACE_H} decorative critical={emotionTone(c.emotion) === "critical"} />
                      </span>
                      <span style={{ gridColumn: 2, gridRow: 1, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 6 }}>
                          <TurnArrow waitingOn={c.waitingOn} setByAgent={!!c.waitingSetAt} source={c.waitingSource} note={c.waitingNote} />
                          <strong style={{ fontSize: 16, color: "#fff", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.customerName}</strong>
                          {replyBrief(c.customerReplySec) && <span data-reply-speed title={REPLY_HINT} style={{ flex: "none", whiteSpace: "nowrap", fontSize: 13, color: on ? "#F2F0FF" : "var(--on-chrome-2)", fontVariantNumeric: "tabular-nums" }}>{replyBrief(c.customerReplySec)}<span className="sr-only"> average reply time</span></span>}
                        </span>
                        <span data-row-time style={{ flex: "none", whiteSpace: "nowrap", fontSize: 12.5, color: on ? "#F2F0FF" : "var(--on-chrome-3)", fontVariantNumeric: "tabular-nums" }}>{timeLabel(c.lastMessage ? c.lastMessage.sentAt : c.createdAt)}</span>
                      </span>
                      <span style={{ gridColumn: 2, gridRow: 2, minWidth: 0, color: sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.lastMessage?.text ?? ""}</span>
                      {/* Row 3: the wait timer shares the channel pill's line, so the two are centred on each other. */}
                      <span style={{ gridColumn: 1, gridRow: 3, alignSelf: "center", justifySelf: "center" }}><WaitTimer c={c} on={on} /></span>
                      <span style={{ gridColumn: 2, gridRow: 3, display: "flex", gap: 6, flexWrap: "nowrap", alignItems: "center" }}>
                        <span data-channel={c.channel} style={{ display: "inline-flex" }}><StatusPill tone="neutral"><ChannelIcon channel={c.channel} size={12} />{channelName(c.channel)}</StatusPill></span>
                        {c.unread > 0 && (
                          <span data-unread title={`${c.unread} unread`} style={{ boxSizing: "border-box", minWidth: PILL_H, height: PILL_H, borderRadius: 999, background: "#fff", color: "#3B2A99", fontWeight: 700, fontSize: 13, lineHeight: "20px", display: "inline-flex", alignItems: "center", justifyContent: "center", padding: "0 8px" }}>
                            {c.unread}<span className="sr-only"> unread</span>
                          </span>
                        )}
                      </span>
                      <span style={{ gridColumn: 2, minWidth: 0, display: "flex", flexDirection: "column", gap: 5 }}>
                        <WaitStatus c={c} on={on} />
                        <DependencyLine c={c} on={on} />
                        {c.burst && (
                          <span data-burst-note title={c.burst.text} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, color: on ? "#fff" : "var(--on-chrome-2)", fontVariantNumeric: "tabular-nums" }}>
                            <Sparkle size={12} />{burstNote(c.burst)}
                          </span>
                        )}
                        {meta &&<span style={{ background: on ? "rgba(255,255,255,0.18)" : "var(--chrome-3)", color: on ? "#fff" : "var(--on-chrome-2)", borderRadius: 9, padding: "5px 10px", fontSize: 13 }}>{meta}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
