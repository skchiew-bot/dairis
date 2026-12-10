import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSession } from "../../api/session";
import { MoodAvatar } from "./MoodAvatar";
import type { AirisPanel, ArticulatedSend, HeldReply } from "@dairis/contracts";
import type { ChatDetailT, ChatMessageT, CloseReason, FieldName, InquiryT, NextStepDetailsT, NextStepFlagT } from "../../api/types";
import { useReducer } from "react";
import { AdviceCard, BurstNote, CooldownOverride, GuardCaption, ValidationPanel } from "./ComposerGuards";
import { adviceView, alsoFlaggedLine, awaitsDecision, guardReducer, NO_GUARDS, pauseOverrideBody, sendExtrasFor, validationView, visibleGuards, type SendExtras, type SendOutcome } from "./sendFlow";
import { getNextStepDetails } from "../../api/client";
import { AuditTrail } from "./AuditTrail";
import { Avatar, Button, StatusPill } from "../../ui";
import { blockReasonLabel } from "./labels";
import { CustomerDetails } from "./CustomerDetails";
import { RevealButton } from "./RevealButton";
import { clock, initialsOf, useNow } from "./Inbox";
import { initialCloseReason } from "./actions";
import { QUEUE_NAME } from "./airisView";
import { Check, ChannelIcon, channelName, SentimentIcon, Sparkle, SendIcon, Warn } from "./icons";
import { buildTranscript, verificationCardChip, type TranscriptEntry } from "./transcript";
import { ArticulatorStrip } from "./ArticulatorStrip";
import { articulatorStripAllowed } from "./draft";
import { WaitingCaption, WaitingToggle } from "./WaitingSwitch";
import { ArticulatePanel } from "./ArticulatePanel";
import { useArticulate } from "./useArticulate";
import { InquiryBar } from "./InquiryBar";
import { inquiryCardChip } from "./inquiryView";
import { useDraft } from "./useDraft";
import { appendQuestions, clockLabel, holdLabel, isLocked, lockUntil, secondsLeft } from "./holdView";
import { emotionTone } from "./tone";
import { pauseLine } from "./activityView";
import type { Loadable, Revealed } from "./useWorkbench";

const REASONS: { id: CloseReason; label: string }[] = [
  { id: "resolved", label: "Resolved" },
  { id: "pending_technician", label: "Pending Technician" },
  { id: "pending_delivery", label: "Pending Delivery" },
  { id: "abuse_policy", label: "Abuse Policy" },
  { id: "no_response", label: "No Response" },
];
/** Live (Sutera Pay): Resolved sends the survey, Not Resolved leaves the case open (the survey is held) and No Response closes an unanswered chat. The abuse policy close stays Airis-only. */
const LIVE_REASONS: { id: CloseReason; label: string }[] = [
  { id: "resolved", label: "Resolved" },
  { id: "pending_technician", label: "Not Resolved" },
  { id: "no_response", label: "No Response" },
];
const EXTRA_ACTIONS = new Set(["Verify Identity", "Use Suggested Reply", "Close Chat"]);

type Notice = { kind: "greeting_warning" | "greeting_blocked" | "waiting_note" | "exception"; title: string | null; text: string | null };

/** The agent's held reply at the end of the thread: what the customer will get, when, and the two ways out. */
function HeldBubble({ hold, now, busy, onSendNow, onEdit }: { hold: HeldReply; now: number; busy: boolean; onSendNow: () => void; onEdit: () => void }) {
  return (
    <div role="group" aria-label="Held Reply" style={{ alignSelf: "flex-end", maxWidth: "80%", display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
      {/* Plain pill: the label's casing comes from holdLabel, not from the pill's Title Case pass. */}
      <span style={{ display: "inline-flex", whiteSpace: "nowrap", background: hold.reason === "waiting_note" ? "var(--status-info-bg)" : "var(--status-watch-bg)", color: hold.reason === "waiting_note" ? "var(--status-info-ink)" : "var(--status-watch-ink)", borderRadius: 999, padding: "2px 12px", fontSize: 13, lineHeight: "20px", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{holdLabel(hold, now)}</span>
      <div style={{ background: "#fff", color: "var(--ink)", border: "2px dashed var(--purple)", borderRadius: 14, padding: "8px 14px", whiteSpace: "pre-line" }}>{hold.mergedText}</div>
      <span style={{ display: "flex", gap: 8 }}>
        <Button disabled={busy} onClick={onSendNow} style={{ borderRadius: 999, padding: "0 20px" }}>Send Now</Button>
        <Button variant="secondary" disabled={busy} onClick={onEdit} style={{ borderRadius: 999, padding: "0 20px" }}>Edit</Button>
      </span>
    </div>
  );
}

const small = { fontSize: 12.5, color: "var(--muted-on-lavender)" } as const;

const inquiryTag = (n: number) => (
  <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--purple)", background: "var(--purple-100)", borderRadius: 999, padding: "0 8px", lineHeight: "18px" }}>{`Inquiry ${n}`}</span>
);

function Entry({ e, customerName, agentName, verification, inquiries, onLookUp, onExplain }: { e: TranscriptEntry; customerName: string; agentName: string; verification: AirisPanel["verification"] | null; inquiries: InquiryT[]; onLookUp: (m: ChatMessageT) => void; onExplain: (text: string) => void }) {
  if (e.kind === "verification") {
    return (
      <div role="group" aria-label="Identity Verification" style={{ alignSelf: "flex-start", width: "min(86%, 520px)", background: "var(--airis-card)", border: "1.5px solid var(--purple-200)", borderRadius: 14, padding: "10px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontWeight: 700, color: "var(--status-info-ink)", fontSize: 14 }}>
          <Sparkle /> Airis · Identity Verification
          {e.inquiry >= 2 && inquiryTag(e.inquiry)}
          <StatusPill tone={(e.inquiry >= 2 ? inquiries.find((i) => i.number === e.inquiry)?.verified : verification?.verified) ? "ok" : "watch"}>
            {e.inquiry >= 2 ? inquiryCardChip(inquiries.find((i) => i.number === e.inquiry), e.checks.length) : verificationCardChip(verification, e.checks.length)}
          </StatusPill>
          <span style={{ marginLeft: "auto", ...small }}>{clock(e.sentAt)}</span>
        </span>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {e.checks.map((c, i) => (
            <li key={i} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14.5 }}>
              <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: "50%", background: "var(--status-ok-strong)", color: "#fff", display: "inline-flex", alignItems: "center", justifyContent: "center" }}><Check size={12} /></span>
              <strong>{c}</strong> · Answer received
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const m = e.message;
  const time = clock(m.sentAt);
  if (e.kind === "customer") {
    return (
      <div style={{ alignSelf: "flex-start", maxWidth: "82%", display: "flex", gap: 8, alignItems: "flex-end" }}>
        <Avatar initials={initialsOf(customerName)} size={32} />
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          {(e.showName || (m.inquiry ?? 0) >= 2) && (
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink)", display: "flex", gap: 8, alignItems: "center" }}>
              {e.showName && customerName}{(m.inquiry ?? 0) >= 2 && inquiryTag(m.inquiry!)}
            </span>
          )}
          <div style={{ background: "#fff", border: "1.5px solid var(--line)", borderRadius: 14, padding: "8px 14px" }}>
            {m.text}
            <span style={{ display: "block", fontSize: 12, color: "var(--ink-muted)", marginTop: 2 }}>{[m.tag, time].filter(Boolean).join(" ")}</span>
          </div>
          {m.articulatorHint && (
            <span role="group" aria-label="Airis Hint" style={{ alignSelf: "flex-start", marginTop: 4, display: "inline-flex", alignItems: "center", gap: 8, background: "var(--airis-card)", border: "1.5px solid var(--purple-200)", borderRadius: 999, padding: "3px 6px 3px 12px", fontSize: 13, color: "var(--status-info-ink)", fontWeight: 600 }}>
              <Sparkle size={14} />{m.articulatorHint.text}
              <button type="button" onClick={() => onExplain(m.articulatorHint!.explain)} style={{ border: 0, background: "var(--purple)", color: "#fff", borderRadius: 999, padding: "2px 12px", fontWeight: 700, fontSize: 13, fontFamily: "inherit", minHeight: 26 }}>Explain Simply</button>
            </span>
          )}
          {m.accountHint && (
            <span role="group" aria-label="Airis Hint" style={{ alignSelf: "flex-start", marginTop: 4, display: "inline-flex", alignItems: "center", gap: 8, background: "var(--airis-card)", border: "1.5px solid var(--purple-200)", borderRadius: 999, padding: "3px 6px 3px 12px", fontSize: 13, color: "var(--status-info-ink)", fontWeight: 600 }}>
              <Sparkle size={14} />Airis: another account mentioned
              <button type="button" onClick={() => onLookUp(m)} style={{ border: 0, background: "var(--purple)", color: "#fff", borderRadius: 999, padding: "2px 12px", fontWeight: 700, fontSize: 13, fontFamily: "inherit", minHeight: 26 }}>Look Up</button>
            </span>
          )}
        </div>
      </div>
    );
  }
  if (e.kind === "airis") {
    // A message Airis sent to the customer is company-side, so it sits on the right with the agent's replies. An Airis note for the
    // agent only (customerFacing false, from the API) sits in the middle: neither side of the conversation sent it.
    const toCustomer = m.customerFacing;
    return (
      <div data-airis-message={toCustomer ? "customer" : "note"} style={{ alignSelf: toCustomer ? "flex-end" : "center", width: toCustomer ? "min(80%, 560px)" : "min(86%, 560px)", background: "var(--airis-card)", border: `1.5px ${toCustomer ? "solid" : "dashed"} var(--purple-200)`, borderRadius: 14, padding: "9px 14px" }}>
        <span style={{ fontWeight: 700, fontSize: 13, display: "flex", alignItems: "center", gap: 6, marginBottom: 3, color: "var(--status-info-ink)" }}>
          <Sparkle /> <span>Airis</span>{m.tag && <span style={{ fontWeight: 600, ...small }}>· {m.tag}</span>}
          <span style={{ marginLeft: "auto", fontWeight: 600, ...small }}>{time}</span>
        </span>
        {m.text}
      </div>
    );
  }
  return (
    <div style={{ alignSelf: "flex-end", maxWidth: "80%", display: "flex", flexDirection: "column", gap: 3, alignItems: "flex-end" }}>
      <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--status-info-ink)" }}>{m.tag && m.tag.startsWith(`${agentName} ·`) ? m.tag : [agentName, m.tag].filter(Boolean).join(" · ")}</span>
      <div style={{ background: "var(--purple)", color: "#fff", borderRadius: 14, padding: "8px 14px" }}>{m.text}</div>
      <span style={{ fontSize: 12, color: "var(--muted-on-lavender)", display: "inline-flex", alignItems: "center", gap: 8 }}>
        {m.readerVerdict && <StatusPill tone={m.readerVerdict === "understood" ? "ok" : "watch"}>{m.readerVerdict === "understood" ? <><Check size={12} />Understood</> : "Not Understood"}</StatusPill>}
        {time}
      </span>
    </div>
  );
}

/** Demo controls in the chat header, Simulator mode only. The menu reflects ChatDetail.customerQuiet. */
function MoreMenu({ quiet, disabled, onQuiet, anotherAccount, onAnotherAccount, technicalDraft, onTechnicalDraft, incompleteDraft, onIncompleteDraft, onDemoEmail, busy }: { quiet: boolean; disabled: boolean; onQuiet: (quiet: boolean) => void; anotherAccount: boolean; onAnotherAccount: () => void; technicalDraft: boolean; onTechnicalDraft: () => void; incompleteDraft: boolean; onIncompleteDraft: () => void; onDemoEmail?: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = (label: string, on: boolean, run: () => void) => (
    <button type="button" role="menuitem" disabled={!on} onClick={() => { setOpen(false); run(); }}
      style={{ textAlign: "left", minHeight: 40, border: 0, borderRadius: 8, background: "transparent", color: on ? "var(--ink)" : "var(--ink-muted)", padding: "0 10px", fontSize: 15, fontWeight: 600, whiteSpace: "nowrap" }}>
      {label}
    </button>
  );
  return (
    <span ref={box} style={{ position: "relative", display: "inline-flex" }}>
      <button type="button" aria-label="More Chat Actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        style={{ width: 40, height: 40, border: "1px solid var(--line)", borderRadius: "50%", background: open ? "var(--purple-100)" : "#fff", color: "var(--ink)", fontSize: 20, lineHeight: 1, fontWeight: 700 }}>
        <span aria-hidden="true">⋮</span>
      </button>
      {open && (
        <div role="menu" aria-label="More Chat Actions" style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 20, background: "#fff", border: "1px solid var(--line)", borderRadius: 12, padding: 8, boxShadow: "0 12px 32px rgba(32,20,90,0.18)", display: "flex", flexDirection: "column", gap: 2 }}>
          {item("Customer Goes Quiet (Demo)", !disabled && !quiet, () => onQuiet(true))}
          {item("Customer Replies Again (Demo)", !disabled && quiet, () => onQuiet(false))}
          {item("Customer Asks About Another Account (Demo)", !disabled && anotherAccount, onAnotherAccount)}
          {technicalDraft && item("Agent Types a Technical Reply (Demo)", !disabled, onTechnicalDraft)}
          {incompleteDraft && item("Agent Types an Incomplete Reply (Demo)", !disabled, onIncompleteDraft)}
          {onDemoEmail && item("Customer Sends an Email (Demo)", !busy, onDemoEmail)}
        </div>
      )}
    </span>
  );
}

export function Conversation(props: {
  detail: ChatDetailT; panel: Loadable<AirisPanel>; revealed: Revealed | null; revealNote: string | null; actionNote: string | null; busy: boolean; agentName: string;
  onReveal: (f: FieldName, inquiry?: number) => void; onSend: (text: string, useRewrite?: boolean, sendAnyway?: boolean, articulated?: ArticulatedSend, skipNextStep?: boolean, extras?: SendExtras) => Promise<SendOutcome | null>; onSendHeldNow: () => void; onEditHeld: () => Promise<string | null>; debounceSeconds: number; onAct: (t: "verify_identity" | "pulse_check", inquiry?: number) => void; onClose: (r: CloseReason) => void; onQuiet: (quiet: boolean) => void;
  onSelectInquiry: (n: number) => void; onAddInquiry: () => void; onLookUp: (query: string, messageId: string) => void; onAnotherAccount: () => void; onKeep: (draftHash: string) => void;
  /** Customer Sends an Email (Demo): a new email chat from the demo email customer (POST /v1/simulator/email). */
  onDemoEmail?: () => void;
  onSetWaiting: (on: "agent" | "customer" | "internal" | "external", note?: string) => void; waitingNote: string | null;
  /** Agent Activity: told only whether the reply box is empty, never what it holds. */
  onDraftEmpty?: (empty: boolean) => void;
  /** Opens another chat (the customer named in the send pause line). */
  onOpenChat?: (chatId: string) => void;
}) {
  const { detail, panel, revealed, revealNote, actionNote, busy, agentName, onReveal, onSend, onSendHeldNow, onEditHeld, debounceSeconds, onAct, onClose, onQuiet, onSelectInquiry, onAddInquiry, onLookUp, onAnotherAccount, onKeep, onSetWaiting, waitingNote, onDraftEmpty, onOpenChat, onDemoEmail } = props;
  const simulator = useSession()?.mode === "simulator";
  const p = panel.data;
  const closedNow = !!p?.closed || detail.section === "ended";
  const d = useDraft(detail.id, p, busy, detail.consolidationOn, !closedNow && detail.agentId !== null, onKeep, !closedNow && detail.agentId !== null && !!detail.nextStepDemoDraft);
  const art = useArticulate(detail.id, d.text);
  const hold = detail.hold;
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Reply consolidation notice from the last send, and the Send lock (LM5). Both clear when the agent edits or changes chat.
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lockedTo, setLockedTo] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hold && !isLocked(lockedTo, Date.now())) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [hold, lockedTo]);
  useEffect(() => { setNotice(null); setLockedTo(0); }, [detail.id]);
  // A held-note notice goes when the hold does (delivered, replaced or edited).
  useEffect(() => { if (!hold) setNotice((n) => (n?.kind === "waiting_note" ? null : n)); }, [hold]);
  const locked = isLocked(lockedTo, now);
  // Wave 2 composer guards (sendFlow.ts): validation, optimization advice, the cooldown exception and the burst guard, each kept
  // beside the draft it belongs to. The draft check's validation joins them when it answers.
  const [guards, dispatchGuards] = useReducer(guardReducer, NO_GUARDS);
  useEffect(() => { dispatchGuards({ type: "reset" }); }, [detail.id]);
  const checkedText = d.checked?.text ?? null;
  const checkedValidation = d.checked?.validation ?? null;
  useEffect(() => { if (checkedText !== null) dispatchGuards({ type: "checked", text: checkedText, validation: checkedValidation }); }, [checkedText, checkedValidation]);
  const guardClock = useNow(!!guards.pause || !!guards.burst);
  const g = visibleGuards(guards, closedNow ? "\u0000" : d.text, guardClock);
  // No Next Step (docs/next-step-audit-trail.md): the flag the API last returned for this draft, the verified details it gave, and the Audit Trail dialog.
  // The API decides; this keeps what it said on screen until its next answer.
  const [nsFlag, setNsFlag] = useState<NextStepFlagT | null>(null);
  const [nsStopped, setNsStopped] = useState(false);
  const [nsDetails, setNsDetails] = useState<NextStepDetailsT | null>(null);
  const [nsNote, setNsNote] = useState<string | null>(null);
  const [nsAdded, setNsAdded] = useState(false);
  const [nsPassed, setNsPassed] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditBump, setAuditBump] = useState(0);
  const passTimer = useRef<ReturnType<typeof setTimeout>>();
  const clearNextStep = () => { setNsFlag(null); setNsStopped(false); setNsDetails(null); setNsNote(null); };
  useEffect(() => { clearNextStep(); setNsAdded(false); setNsPassed(false); setAuditOpen(false); clearTimeout(passTimer.current); }, [detail.id]);
  useEffect(() => () => clearTimeout(passTimer.current), []);
  // The next advise answer for the draft replaces what is shown. A pass after Add to Reply shows Next Step Included for 3 s.
  useEffect(() => {
    if (!d.nextStepAnswered) return;
    if (d.nextStep) { setNsFlag(d.nextStep); return; }
    setNsFlag(null); setNsStopped(false); setNsDetails(null);
    if (nsAdded) {
      setNsAdded(false); setNsPassed(true);
      clearTimeout(passTimer.current);
      passTimer.current = setTimeout(() => setNsPassed(false), 3000);
    }
  }, [d.nextStep, d.nextStepAnswered]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!d.text.trim()) clearNextStep(); }, [d.text]);
  // Message Sent and the Send Pause (docs/send-pause.md): the API's sendPausedUntil, counted down here. Nothing decides whether the pause applies.
  const pauseNow = useNow(!!detail.sendPausedUntil);
  const pauseSec = detail.sendPausedUntil ? secondsLeft(detail.sendPausedUntil, pauseNow) : 0;
  const paused = pauseSec > 0;
  const pause = pauseLine(detail.sendPauseNext, pauseSec, pauseNow);
  // Focus tracking learns only whether the reply box is empty. A closed chat's box is empty; leaving the chat empties it too.
  const draftEmpty = closedNow || !d.text.trim();
  const reportEmpty = useRef(onDraftEmpty);
  reportEmpty.current = onDraftEmpty;
  useEffect(() => { reportEmpty.current?.(draftEmpty); }, [draftEmpty, detail.id]);
  useEffect(() => () => reportEmpty.current?.(true), []);
  const [picking, setPicking] = useState(false);
  const liveWorld = useSession()?.world === "ewallet";
  const [reason, setReason] = useState<CloseReason | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // Follow the newest message, but only when the agent was already at the bottom (or just opened the chat).
  const atBottom = useRef(true);
  const lastChat = useRef(detail.id);
  const onThreadScroll = () => { const el = scroller.current; if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; };
  const tagSig = detail.messages.map((m) => m.tag ?? "").join("|");
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (lastChat.current !== detail.id) { lastChat.current = detail.id; atBottom.current = true; setPicking(false); }
    if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [detail.id, detail.messages.length, tagSig, p?.block, d.view, revealNote, actionNote, p?.closed, !!hold]);

  const closed = !!p?.closed || detail.section === "ended";
  const waiting = detail.agentId === null;
  const label = p?.nextAgentAction ?? null;
  const canType = !closed && !waiting;
  const extra = label && EXTRA_ACTIONS.has(label) ? label : null;
  const checking = d.sendBlockedBy === "checking";

  const runExtra = () => {
    if (!extra || !p) return;
    if (extra === "Verify Identity") onAct("verify_identity", detail.activeInquiry);
    else if (extra === "Close Chat") { setReason(initialCloseReason(p) ?? (liveWorld ? "resolved" : null)); setPicking((v) => !v); }
    else if (p.suggestedReply?.trim()) void onSend(p.suggestedReply);
  };

  /**
   * One click on Send (or Send Anyway, Send Now, Send Recommended, Send as Written). The API decides what happens; this shows what
   * it says. `more` carries a wave 2 choice (docs/behavioral-intelligence.md 5.3 to 5.7) and, for Send Recommended, the text.
   */
  const submit = async (anyway = false, skipNextStep = false, more: { extras?: SendExtras; text?: string; duringPause?: boolean; overrideLabel?: string } = {}) => {
    const text = more.text ?? d.text;
    const base = sendExtrasFor(guards, text);
    setLockedTo(lockUntil(Date.now(), debounceSeconds));
    setNow(Date.now());
    const o = await onSend(text, d.useRewrite || base.useRewrite || undefined, anyway, d.articulated ?? undefined, skipNextStep || undefined, { ...base.extras, ...more.extras });
    setAuditBump((n) => n + 1);
    if (o) dispatchGuards({ type: "sent", outcome: o, sentText: text, wasPaused: !!more.duringPause, overrideLabel: more.overrideLabel ?? null });
    const r = o?.kind === "ok" ? o.data : null;
    // No Next Step: the API stopped the reply. Nothing was sent; show what it says.
    if (r?.nextStep) { setNsFlag(r.nextStep); setNsStopped(true); setNsNote(null); return; }
    if (r) clearNextStep();
    const c = r?.consolidation;
    // Recommend mode may answer a delivered message without a consolidation outcome: the box still empties.
    if (!c) { setNotice(null); if (r?.message) d.clear(); return; }
    if (c.status === "greeting_warning" || c.status === "greeting_blocked") { setNotice({ kind: c.status, title: c.title, text: c.text }); return; }
    if (c.status === "debounced") return;
    d.clear();
    if (c.status === "held" && c.rule === "waiting_note") setNotice({ kind: "waiting_note", title: c.title, text: c.text });
    else if (c.status === "sent" && c.rule?.startsWith("exception_")) setNotice({ kind: "exception", title: c.title, text: c.text });
    else setNotice(null);
  };
  const editHeld = async () => {
    const t = await onEditHeld();
    if (t !== null) { d.fill(t); setNotice(null); composerRef.current?.focus(); }
  };
  const typed = (t: string) => { setNotice(null); d.setText(t); };
  const findDetails = async () => {
    setNsNote(null);
    const r = await getNextStepDetails(detail.id);
    setAuditBump((n) => n + 1);
    if (r.ok) setNsDetails(r.data); else setNsNote(r.unavailable ? "Not available yet" : r.error);
  };
  const addToReply = () => {
    if (!nsDetails) return;
    d.fill(`${d.text.replace(/\s+$/, "")} ${nsDetails.insert}`);
    setNsAdded(true);
    setNsDetails(null);
    composerRef.current?.focus();
  };
  const bundled = d.advisories?.bundledQuestions && d.advisories.bundledQuestions.missing.length ? d.advisories.bundledQuestions : null;
  const exceptionAdvice = d.advisories?.exception ?? null;

  const emotion = p?.emotion ?? detail.emotion;
  const strip = closed ? p?.closed?.label ?? "Chat ended" : waiting ? "Kept warm by Airis · Waiting for a free slot" : null;
  const entries = buildTranscript(detail.messages);

  // After a re-block the alert shows what was checked and the rewrite the check offered.
  const shown = d.view === "alert" && p?.block
    ? d.draft.status === "blocked" && d.draft.blocked
      ? { original: d.draft.checkedText ?? p.block.original, reason: d.draft.blocked.reason, rewrite: d.draft.blocked.rewrite ?? p.block.rewrite }
      : p.block
    : null;
  /** A hard stop shows in the Message Blocked alert; the other criteria the same check flagged become one line inside it. */
  const alsoFlagged = shown && g.validation ? alsoFlaggedLine(validationView(g.validation.v)) : null;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, background: "var(--surface-convo)" }}>
      <div style={{ flex: "none", padding: "10px 16px", background: "#fff", borderBottom: "1px solid var(--line)", display: "flex", alignItems: "center", gap: 12 }}>
        {/* 35% bigger than the first 64 px (asked for on 8 Dec 2026). The picture's see-through top and bottom overlap the header's padding, so the header keeps its height. */}
        <span style={{ flex: "none", display: "inline-flex", marginBlock: -11 }}><MoodAvatar key={detail.id} chatId={detail.id} emotion={p?.emotion ?? detail.emotion} height={86} /></span>
        <span style={{ flex: "0 1 auto", minWidth: 130, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
          <span style={{ fontSize: 19, lineHeight: "24px" }}>
            <RevealButton chatId={detail.id} field="name" masked={detail.customer.nameMasked} label="customer name" revealed={revealed} onReveal={onReveal} size={19} />
          </span>
          <span style={{ fontSize: 14, color: "var(--muted-on-lavender)", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <ChannelIcon channel={detail.channel} /> <span className="sr-only">{channelName(detail.channel)}</span>
            <RevealButton chatId={detail.id} field="phone" masked={detail.customer.phoneMasked} label="phone number" revealed={revealed} onReveal={onReveal} size={14} />
          </span>
          <span style={{ fontSize: 12.5, color: "var(--muted-on-lavender)", display: "inline-flex", alignItems: "center", gap: 8 }}>
            {!waiting && <span>Assigned to {agentName}</span>}
            <Button variant="secondary" aria-haspopup="dialog" onClick={() => setAuditOpen(true)} style={{ minHeight: 24, padding: "0 10px", borderRadius: 999, fontSize: 12.5, lineHeight: "20px" }}>Audit Trail</Button>
          </span>
        </span>
        <span style={{ flex: "1 1 0", minWidth: 0, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
          <StatusPill tone="neutral">{QUEUE_NAME}</StatusPill>
          {emotion ? <StatusPill tone={emotionTone(emotion)}><SentimentIcon emotion={emotion} />{emotion}</StatusPill> : <StatusPill tone="neutral">Not Read Yet</StatusPill>}
          {strip && <StatusPill tone={closed ? "neutral" : "ok"}>{strip}</StatusPill>}
          {simulator && <MoreMenu quiet={detail.customerQuiet} disabled={closed || waiting || busy} onQuiet={onQuiet} anotherAccount={detail.anotherAccountDemo} onAnotherAccount={onAnotherAccount} onDemoEmail={onDemoEmail} busy={busy} technicalDraft={!!detail.articulatorDemoDraft} onTechnicalDraft={() => { setNotice(null); d.fill(detail.articulatorDemoDraft ?? ""); composerRef.current?.focus(); }} incompleteDraft={!!detail.nextStepDemoDraft} onIncompleteDraft={() => { setNotice(null); clearNextStep(); d.fill(detail.nextStepDemoDraft ?? ""); composerRef.current?.focus(); }} />}
        </span>
      </div>
      <InquiryBar inquiries={detail.inquiries} active={detail.activeInquiry} canAdd={!closed && !waiting} onSelect={onSelectInquiry} onAdd={onAddInquiry} />
      {/* When the reply area is tall (a Message Blocked strip) on a short screen, the open details give up height and scroll inside,
          so the reply box and Send stay on screen and the page never scrolls. 56 px keeps the Customer Details header showing. */}
      <div data-details-wrap style={{ flex: "0 1 auto", minHeight: 56, overflowY: "auto" }}>
        <CustomerDetails key={detail.id} detail={detail} panel={p} revealed={revealed} note={revealNote} onReveal={onReveal} />
      </div>
      <div ref={scroller} onScroll={onThreadScroll} className="wb-col" aria-live="polite" tabIndex={0} aria-label="Conversation" style={{ flex: "1 1 0", minHeight: 56, padding: "12px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
        {entries.map((e, i) => <Entry key={e.kind === "verification" ? e.id : e.message.id + i} e={e} customerName={detail.customerName} agentName={agentName} verification={p?.verification ?? null} inquiries={detail.inquiries} onLookUp={(m) => m.accountHint && onLookUp(m.accountHint.query, m.id)} onExplain={(t) => { if (!canType || busy) return; setNotice(null); d.fill(t, "explain"); composerRef.current?.focus(); }} />)}
        {hold && <HeldBubble hold={hold} now={now} busy={busy} onSendNow={onSendHeldNow} onEdit={() => void editHeld()} />}
      </div>
      <div style={{ flex: "none", position: "relative", background: "#fff", borderTop: "1px solid var(--line)", padding: "10px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
        {shown && (
          <div role="alert" style={{ border: "1.5px solid var(--status-critical-bg)", background: "#FEF1EF", borderRadius: 14, padding: "8px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
            <strong style={{ color: "var(--status-alert-ink)", fontSize: 14.5, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <StatusPill tone="critical" blink><Warn />Message Blocked</StatusPill>
              {blockReasonLabel(shown.reason)}
            </strong>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "stretch" }}>
              <div style={{ flex: "1 1 180px", border: "1px solid var(--status-critical-bg)", borderRadius: 10, padding: "6px 10px", background: "#fff", fontSize: 13.5 }}>
                <strong style={{ display: "block", fontSize: 12, color: "var(--muted-on-lavender)" }}>Original</strong>{shown.original}
              </div>
              <div style={{ flex: "1 1 180px", border: "1.5px solid var(--purple)", borderRadius: 10, padding: "6px 10px", background: "#fff", fontSize: 13.5 }}>
                <strong style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--status-info-ink)" }}><Sparkle size={12} /> Articulator AI Rewrite</strong>{shown.rewrite}
              </div>
              <Button disabled={busy || checking} onClick={() => void d.applyRewrite(shown.rewrite)} style={{ alignSelf: "center", borderRadius: 999, padding: "0 20px" }}>Use Rewrite</Button>
            </div>
            {alsoFlagged && <span data-also-flagged style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{alsoFlagged}</span>}
          </div>
        )}
        {d.view === "applied" && (
          <div role="status" style={{ border: "1.5px solid #9AD3B0", background: "var(--status-ok-bg)", color: "var(--status-ok-ink)", borderRadius: 12, padding: "6px 12px", fontSize: 14, fontWeight: 600, display: "flex", gap: 8, alignItems: "center" }}>
            <Check size={16} /> Rewrite applied · Passed the Airis check · Review and send
          </div>
        )}
        {d.draft.status === "error" && (
          <div role="status" style={{ fontSize: 13, color: "var(--status-watch-ink)", fontWeight: 600 }}>The check did not finish · Airis checks again when you send</div>
        )}
        {notice && (
          <div role="status" aria-label={notice.title ?? "Notice"} style={{ border: `1.5px solid ${notice.kind === "greeting_warning" ? "#E0A526" : notice.kind === "greeting_blocked" ? "#F0A7A0" : "var(--purple-200)"}`, background: notice.kind === "greeting_warning" ? "#FFF8E6" : notice.kind === "greeting_blocked" ? "#FEF1EF" : "var(--purple-100)", borderRadius: 12, padding: "8px 12px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 2 }}>
              {notice.kind === "exception"
                ? <strong style={{ fontSize: 14.5 }}>{[notice.title, notice.text].filter(Boolean).join(" · ")}</strong>
                : <>
                    {notice.title && <strong style={{ fontSize: 14.5 }}>{notice.title}</strong>}
                    {notice.text && <span style={{ fontSize: 13.5 }}>{notice.text}</span>}
                  </>}
            </span>
            {notice.kind === "greeting_warning" && (
              <span style={{ display: "flex", gap: 8 }}>
                <Button disabled={busy} onClick={() => composerRef.current?.focus()} style={{ borderRadius: 999, padding: "0 18px" }}>Add the Answer</Button>
                <Button variant="secondary" disabled={busy || locked} onClick={() => void submit(true)} style={{ borderRadius: 999, padding: "0 18px" }}>Send Anyway</Button>
              </span>
            )}
          </div>
        )}
        {!notice && exceptionAdvice && (
          <div role="status" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13.5 }}>
            <StatusPill tone="info">{`Sent Separately · ${exceptionAdvice.label}`}</StatusPill>
            <span style={{ color: "var(--ink-muted)" }}>This reply goes out on its own, not merged.</span>
          </div>
        )}
        {canType && nsFlag && (
          <div role="group" aria-label={nsFlag.title} style={{ border: "1.5px solid #E0A526", background: "var(--status-watch-bg)", color: "var(--status-watch-ink)", borderRadius: 12, padding: "8px 12px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 2 }}>
              <strong style={{ fontSize: 14.5 }}>{nsFlag.title}</strong>
              <span style={{ fontSize: 13.5 }}>{nsFlag.text}</span>
              <span style={{ fontSize: 12.5 }}>{nsFlag.caption}</span>
            </span>
            <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {nsFlag.canFindDetails && <Button disabled={busy} onClick={() => void findDetails()} style={{ borderRadius: 999, padding: "0 18px" }}>Find Verified Details</Button>}
              {nsStopped && <Button variant="secondary" disabled={busy || locked || paused} onClick={() => void submit(false, true)} style={{ borderRadius: 999, padding: "0 18px" }}>Send Anyway</Button>}
            </span>
            {nsNote && <span role="alert" style={{ flexBasis: "100%", fontSize: 13, fontWeight: 600 }}>{nsNote}</span>}
            {nsDetails && (
              <section aria-label="Verified in the Case Record" style={{ flexBasis: "100%", background: "#fff", color: "var(--ink)", border: "1.5px solid var(--purple-200)", borderRadius: 10, padding: "8px 12px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 2 }}>
                  <strong style={{ fontSize: 13, color: "var(--status-info-ink)", display: "flex", alignItems: "center", gap: 6 }}><Check size={14} />Verified in the Case Record</strong>
                  <span style={{ fontSize: 14.5 }}><strong>{nsDetails.label}</strong> · {nsDetails.text}</span>
                  <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{nsDetails.source}</span>
                </span>
                <Button disabled={busy} onClick={addToReply} style={{ borderRadius: 999, padding: "0 18px" }}>Add to Reply</Button>
              </section>
            )}
          </div>
        )}
        {canType && !nsFlag && nsPassed && (
          <div role="status" style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <StatusPill tone="ok"><Check size={12} />Next Step Included</StatusPill>
          </div>
        )}
        {bundled && (
          <div role="group" aria-label={bundled.title} style={{ border: "1.5px solid var(--purple-200)", background: "var(--purple-100)", borderRadius: 12, padding: "8px 12px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 2 }}>
              <strong style={{ fontSize: 14.5 }}>{bundled.title}</strong>
              <span style={{ fontSize: 13.5 }}>{bundled.missing.join(" ")}</span>
            </span>
            <Button disabled={busy} onClick={() => { d.fill(appendQuestions(d.text, bundled.missing)); composerRef.current?.focus(); }} style={{ borderRadius: 999, padding: "0 18px" }}>Add Questions</Button>
          </div>
        )}
        {canType && art.open && (
          <ArticulatePanel result={art.result} loading={art.loading} error={art.error} busy={busy} onPick={art.pick} onClose={art.close}
            onUse={(t) => { art.close(); setNotice(null); d.fill(t, "articulate"); composerRef.current?.focus(); }}
            onKeep={(h) => { art.close(); onKeep(h); composerRef.current?.focus(); }} />
        )}
        {canType && !art.open && d.articulator && articulatorStripAllowed(d.view) && !awaitsDecision(g) && <ArticulatorStrip a={d.articulator} selected={d.articulatorSelected} busy={busy} onSelect={d.selectChip} onUse={d.useVersion} onKeep={d.keepMine} />}
        {canType && paused && (
          <div role="status" data-send-pause style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13.5, color: "var(--ink-muted)" }}>
            <StatusPill tone="ok"><Check size={12} />Message Sent</StatusPill>
            <span>
              {pause.name && detail.sendPauseNext && (
                <button type="button" data-pause-next={detail.sendPauseNext.chatId} onClick={() => onOpenChat?.(detail.sendPauseNext!.chatId)}
                  aria-label={`Open the chat with ${pause.name}, waiting ${pause.waited}`}
                  style={{ border: 0, background: "transparent", padding: 0, font: "inherit", fontWeight: 700, color: "var(--status-info-ink)", textDecoration: "underline", textUnderlineOffset: 2, cursor: "pointer" }}>
                  {pause.name}
                </button>
              )}
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{pause.text}</span>
            </span>
            {/* 5.3: the API decides whether this draft may go now (essential content, or a reason the agent gives). Send itself stays off. */}
            {d.text.trim() && !g.pause && (
              <Button variant="secondary" data-send-during-cooldown disabled={busy || locked} onClick={() => void submit(false, false, { duringPause: true })} style={{ minHeight: 32, borderRadius: 999, padding: "0 14px", fontSize: 13.5 }}>Send During Cooldown</Button>
            )}
          </div>
        )}
        {canType && detail.burst && (
          <div role="status" data-burst style={{ border: "1.5px solid var(--purple-200)", background: "var(--purple-100)", color: "var(--status-info-ink)", borderRadius: 12, padding: "6px 12px", fontSize: 14, fontWeight: 600, display: "flex", gap: 8, alignItems: "center" }}>
            <Sparkle size={14} />{detail.burst.text}
          </div>
        )}
        {/* Wave 2 guard cards: held to a height that keeps the reply box and Send on screen at 1366 x 768 (workbench.css). */}
        <div className="wb-guard-stack">
        {canType && g.pause && g.pause.refusal.overrideReasons.length > 0 && (
          <CooldownOverride key={g.pause.refusal.pausedUntil} refusal={g.pause.refusal} busy={busy} locked={locked}
            onSendNow={(reason, label, note) => void submit(false, false, { extras: { pauseOverride: pauseOverrideBody(reason, note) }, duringPause: true, overrideLabel: label })} />
        )}
        {canType && g.burst && <BurstNote refusal={g.burst.refusal} now={guardClock} busy={busy} locked={locked} onSendAnyway={() => void submit(false, false, { extras: { ignoreBurst: true } })} />}
        {canType && g.advice && (
          <AdviceCard view={adviceView(g.advice.a, detail.channel)} busy={busy} locked={locked}
            onKeepWriting={() => { dispatchGuards({ type: "keepWriting" }); composerRef.current?.focus(); }}
            onSendRecommended={(t) => { const id = g.advice!.a.adviceId; d.fill(t); void submit(false, false, { text: t, extras: { advice: { adviceId: id, choice: "recommended" } } }); }}
            onSendAsWritten={() => void submit(false, false, { extras: { advice: { adviceId: g.advice!.a.adviceId, choice: "original" } } })} />
        )}
        {canType && g.validation && !shown && (
          <ValidationPanel view={validationView(g.validation.v)} sent={g.validation.sent} busy={busy || checking} locked={locked} blockShownAbove={!!shown}
            onAcknowledge={() => void submit(false, false, { extras: { acknowledgeWarnings: true } })}
            onUseRewrite={(t) => { dispatchGuards({ type: "approveRewrite", text: t }); void d.applyRewrite(t); composerRef.current?.focus(); }}
            onEdit={() => composerRef.current?.focus()} onDismiss={() => dispatchGuards({ type: "dismiss", card: "validation" })} />
        )}
        {canType && g.caption && <GuardCaption text={g.caption.text} />}
        </div>
        <textarea ref={composerRef} aria-label="Reply" value={closed ? "" : d.text} disabled={!canType || busy} rows={2}
          placeholder={closed ? "Chat closed." : waiting ? "Waiting for a free slot." : "Type a reply"}
          onChange={(e) => typed(e.target.value)}
          style={{ minHeight: 62, boxSizing: "border-box", border: "1.5px solid var(--ink)", borderRadius: 9, padding: "9px 12px", color: "var(--ink)", fontFamily: "inherit", fontSize: 15, resize: "none", background: canType ? "#fff" : "var(--grey-100)" }} />
        {/* The Waiting toggle and Send stay together on one line; when the row is short of room, the other buttons wrap above them. */}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
          {/* 120 px to start: Articulate, the Waiting control and Send (about 465 px) then fit beside it at 1366 px wide. */}
          <span style={{ flex: "1 1 120px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ fontSize: 13, color: actionNote ? "var(--status-watch-ink)" : "var(--ink-muted)" }}>
              {actionNote ?? (panel.state === "unavailable" ? "Not available yet" : "")}
            </span>
            <WaitingCaption setAt={detail.waitingSetAt} note={waitingNote} party={detail.waitingOn} source={detail.waitingSource} partyNote={detail.waitingNote} />
          </span>
          {canType && (
            <Button variant="secondary" aria-expanded={art.open} disabled={busy || !d.text.trim()} onClick={art.open ? art.close : art.start}
              style={{ borderRadius: 999, padding: "0 18px", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Sparkle size={15} />Articulate
            </Button>
          )}
          {canType && extra && <Button variant="primary" disabled={busy || (paused && extra === "Use Suggested Reply")} onClick={runExtra} style={{ borderRadius: 999, padding: "0 22px" }}>{extra}</Button>}
          <span data-send-group style={{ display: "inline-flex", gap: 10, alignItems: "center", flex: "none" }}>
          <WaitingToggle waitingOn={detail.waitingOn} busy={busy} onSet={onSetWaiting} />
          {canType && (
            <Button variant={extra ? "secondary" : "primary"} disabled={!d.canSend || locked || paused} aria-busy={checking || undefined} aria-label={paused ? `Send, paused for ${pauseSec} ${pauseSec === 1 ? "second" : "seconds"}` : undefined} onClick={() => void submit()} style={{ borderRadius: 999, padding: "0 22px", display: "inline-flex", alignItems: "center", gap: 8 }}>
              {paused ? `Send · ${clockLabel(pauseSec)}` : checking ? "Checking" : <>Send <SendIcon /></>}
            </Button>
          )}
          </span>
        </div>
        {picking && (
          <div role="menu" aria-label="Close reason" style={{ position: "absolute", right: 16, bottom: 64, zIndex: 10, background: "#fff", border: "1px solid var(--line)", borderRadius: 12, padding: 8, boxShadow: "0 12px 32px rgba(32,20,90,0.18)", display: "flex", flexDirection: "column", gap: 4, minWidth: 220 }}>
            <span style={{ fontSize: 13, color: "var(--ink-muted)", padding: "2px 8px" }}>Choose the close reason</span>
            {(liveWorld ? LIVE_REASONS : REASONS).map((r) => (
              <button key={r.id} type="button" role="menuitemradio" aria-checked={reason === r.id} onClick={() => setReason(r.id)}
                style={{ textAlign: "left", minHeight: 40, border: 0, borderRadius: 8, background: reason === r.id ? "var(--purple-100)" : "transparent", color: "var(--ink)", padding: "0 10px", fontSize: 15, fontWeight: 600 }}>
                {r.label}
              </button>
            ))}
            <Button disabled={!reason || busy} onClick={() => { if (!reason) return; setPicking(false); onClose(reason); }} style={{ borderRadius: 999 }}>Confirm Close</Button>
          </div>
        )}
      </div>
      {auditOpen && <AuditTrail chatId={detail.id} refreshKey={`${detail.messages.length}|${auditBump}|${p?.step ?? ""}`} onClose={() => setAuditOpen(false)} />}
    </div>
  );
}
