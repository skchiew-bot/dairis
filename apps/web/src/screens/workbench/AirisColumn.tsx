import type { ReactNode } from "react";
import type { AirisPanel, Journey, StruggleAssessment } from "@dairis/contracts";
import airisLogo from "../../brand/logos/Airis_Logo_Colour.png";
import { Button, StatusPill, sentenceCase, titleCase, type Tone } from "../../ui";
import { caseButtonLabel, journeySummaryText, openedCaseText, ticketStatusLabel, ticketStatusTone } from "./airisView";
import { ChannelIcon, Check, Sparkle, channelName } from "./icons";
import type { AssistOffer } from "@dairis/contracts";
import { AssistCard } from "./AssistCard";
import { feedbackKey, shouldSendFeedback, type AssistAction } from "./assistView";
import { ReaderCard } from "./ReaderCard";
import { StateMessage } from "./StateMessage";
import { caseActionLabel, intentLabel } from "./labels";
import { TONE_STYLE, emotionTone, toneOf } from "./tone";
import type { AssistView, Loadable } from "./useWorkbench";
import { useEffect, useRef, useState } from "react";
import { useSession } from "../../api/session";
import { Link } from "../../router";
import { AgentBriefCard } from "../goldcases/AgentBriefCard";
import { PlaybookView } from "../goldcases/PlaybookView";
import { ArticleView, GoldCaseView } from "../goldcases/ReferenceViews";
import "../goldcases/goldcases.css";

function Card({ title, right, tone = "neutral", children }: { title: string; right?: ReactNode; tone?: Tone; children?: ReactNode }) {
  const t = TONE_STYLE[tone];
  return (
    <section style={{ margin: "0 14px", background: t.bg, border: `1.5px solid ${t.line}`, borderRadius: 14, padding: "10px 16px", fontSize: 14.5, color: "var(--ink)" }}>
      <h2 style={{ margin: 0, fontSize: 16, lineHeight: "24px", fontWeight: 700, display: "flex", flexWrap: "wrap", columnGap: 8, rowGap: 2, alignItems: "center", justifyContent: "space-between", color: "var(--ink)" }}>
        <span>{titleCase(title)}</span>
        {right !== undefined && right !== null && right !== "" && (typeof right === "string"
          ? <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-muted)", textAlign: "right", whiteSpace: "nowrap" }}>{right}</span>
          : <span style={{ flex: "none" }}>{right}</span>)}
      </h2>
      {children && <div style={{ margin: "6px 0 0", whiteSpace: "pre-line" }}>{children}</div>}
    </section>
  );
}

/** "2026-12-02" reads as "2 Dec"; any other date text from the API is shown as given. */
const shortDate = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? `${Number(m[3])} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1]}` : d;
};
const pct = (n: number) => `${Math.round(n * 100)}%`;

const channelKey = (text: string) => { const t = text.toLowerCase(); return t.includes("email") ? "email" : t.includes("voice") || t.includes("call") ? "voice" : t.includes("self") ? "self_service" : t.includes("live") ? "live_chat" : "whatsapp"; };

type CaseState = { busy: boolean; error: string | null };

function CaseCheckCard({ journey, panel, caseState, onOpenCase, onRetry }: { journey: Loadable<Journey>; panel: AirisPanel | null; caseState: CaseState; onOpenCase: (a: "new" | "reopen" | "follow_up") => void; onRetry: () => void }) {
  if (journey.state === "unavailable") return <Card title="Case Check" right="Not available yet" />;
  if (journey.state === "error" && !journey.data) return <section style={{ margin: "0 14px" }}><StateMessage kind="error" title="Could Not Load the Case Check" onRetry={onRetry} /></section>;
  if (!journey.data) return <Card title="Case Check" right="Loading" />;
  const cc = journey.data.caseCheck;
  if (!cc) return <Card title="Case Check" right="Nothing to check yet" />;
  const opened = panel?.openedCase ?? null;
  const t = TONE_STYLE.info;
  return (
    <section aria-label="Case Check" style={{ margin: "0 14px", background: "#fff", border: `2px solid ${t.line}`, borderRadius: 14, padding: "12px 16px", fontSize: 14.5, color: "var(--ink)", boxShadow: "0 2px 8px rgba(93,63,211,0.10)" }}>
      <h2 style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 700, display: "flex", flexWrap: "wrap", columnGap: 8, rowGap: 4, alignItems: "center", justifyContent: "space-between", color: "var(--ink)" }}>
        <span>{titleCase(`Case Check · ${cc.verdict}`)}</span>
        <StatusPill tone="info">{`Confidence ${pct(cc.confidence)}`}</StatusPill>
      </h2>
      <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>{cc.reasons.map((r, i) => <li key={i}>{sentenceCase(r)}</li>)}</ul>
      {cc.linkedTicket && (
        <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>Previous Case <strong style={{ color: "var(--status-info-ink)" }}>{cc.linkedTicket}</strong></span>
          {cc.linkedTicketStatus && <StatusPill tone={ticketStatusTone(cc.linkedTicketStatus)}>{ticketStatusLabel(cc.linkedTicketStatus)}</StatusPill>}
        </div>
      )}
      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
        {opened ? (
          <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", background: "var(--status-ok-bg)", color: "var(--status-ok-ink)", border: "1.5px solid #9AD3B0", borderRadius: 10, padding: "6px 12px", fontWeight: 700 }}>
            <Check size={16} /> {openedCaseText(opened)}
            <StatusPill tone={ticketStatusTone(opened.status)}>{ticketStatusLabel(opened.status)}</StatusPill>
          </div>
        ) : !panel?.closed ? (
          <Button disabled={caseState.busy} aria-busy={caseState.busy || undefined} onClick={() => onOpenCase(cc.action)} style={{ borderRadius: 999, padding: "0 20px" }}>
            {caseState.busy ? "Opening" : caseButtonLabel(cc.action, cc.linkedTicket)}
          </Button>
        ) : null}
        {caseState.error && <span role="alert" style={{ color: "var(--status-alert-ink)", fontSize: 13.5, fontWeight: 600 }}>{caseState.error}</span>}
      </div>
    </section>
  );
}

function JourneyCard({ journey, onRetry }: { journey: Loadable<Journey>; onRetry: () => void }) {
  if (journey.state === "unavailable") return <Card title="Customer Journey" right="Not available yet" />;
  if (journey.state === "error" && !journey.data) return <section style={{ margin: "0 14px" }}><StateMessage kind="error" title="Could Not Load the Journey" onRetry={onRetry} /></section>;
  if (!journey.data) return <Card title="Customer Journey" right="Loading" />;
  const j = journey.data;
  const dotted = { flex: "none", width: 8, height: 8, borderRadius: "50%", marginTop: 8 } as const;
  return (
    <Card title="Customer Journey" right={journeySummaryText(j.summary) ?? j.headline ?? ""}>
      {j.contacts.length === 0 && !j.today && <span style={{ color: "var(--ink-muted)" }}>No earlier contacts.</span>}
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10, whiteSpace: "normal" }}>
        {j.contacts.map((c) => (
          <li key={c.id} style={{ display: "flex", gap: 10 }}>
            <span aria-hidden="true" style={{ ...dotted, background: "var(--purple)" }} />
            <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <ChannelIcon channel={channelKey(c.channel)} size={14} />
                <strong>{shortDate(c.date)}</strong> · {c.channel}{c.ticketId ? ` · ${c.ticketId}` : ""}
                {c.ticketId && c.ticketStatus && <StatusPill tone={ticketStatusTone(c.ticketStatus)}>{ticketStatusLabel(c.ticketStatus)}</StatusPill>}
              </span>
              <span style={{ color: "var(--ink-muted)" }}>{c.summary}</span>
            </span>
          </li>
        ))}
        {j.today && (
          <li style={{ display: "flex", gap: 10 }}>
            <span aria-hidden="true" style={{ ...dotted, background: "var(--status-ok-strong)" }} />
            <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "flex", gap: 6, alignItems: "center" }}><ChannelIcon channel={j.today.channel} size={14} /><strong>Today</strong> · {channelName(j.today.channel)}</span>
              {j.today.summary && <span style={{ color: "var(--ink-muted)" }}>{j.today.summary}</span>}
            </span>
          </li>
        )}
      </ol>
    </Card>
  );
}

/** The selected added inquiry's card: title, progress, steps, and the one next action the API names. */
function InquiryCard({ q, busy, onAct }: { q: NonNullable<AirisPanel["inquiry"]>; busy: boolean; onAct: (type: "verify_identity" | "request_authorisation", inquiry: number) => void }) {
  return (
    <section aria-label={q.title} style={{ margin: "0 14px", background: q.verified ? "var(--status-ok-bg)" : "#fff", border: `2px solid ${q.verified ? "var(--status-ok-strong)" : "var(--purple)"}`, borderRadius: 14, padding: "12px 16px", fontSize: 14.5, color: "var(--ink)", boxShadow: "0 2px 10px rgba(93,63,211,0.18)" }}>
      <h2 style={{ margin: 0, fontSize: 17, lineHeight: "24px", fontWeight: 700, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, color: q.verified ? "var(--status-ok-ink)" : "var(--purple)" }}>
        <span>{q.title}</span>
        <StatusPill tone={q.verified ? "ok" : "watch"}>{`${q.passed} of ${q.of}`}</StatusPill>
      </h2>
      <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 5 }}>
        {q.steps.map((st) => (
          <li key={st.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {st.done
              ? <span aria-hidden="true" style={{ width: 18, height: 18, flex: "none", borderRadius: "50%", background: "var(--status-ok-strong)", color: "#fff", display: "inline-flex", alignItems: "center", justifyContent: "center" }}><Check size={11} /></span>
              : <span aria-hidden="true" style={{ width: 18, height: 18, flex: "none", borderRadius: "50%", border: "2px solid var(--purple-200)", boxSizing: "border-box" }} />}
            <span>{st.label}</span><span className="sr-only">{st.done ? "Done" : "To do"}</span>
          </li>
        ))}
      </ul>
      {q.nextAction && (
        <div style={{ marginTop: 10 }}>
          <Button disabled={busy} onClick={() => onAct(q.nextAction!, q.number)} style={{ borderRadius: 999, padding: "0 20px" }}>{q.nextAction === "request_authorisation" ? "Request Authorisation" : "Verify Identity"}</Button>
        </div>
      )}
    </section>
  );
}

/**
 * Airis Can Help (docs/agent-activity.md section 5): the supportive nudge the API sends when two or more struggle signals agree.
 * Pastel purple, never red: it offers help, it does not flag a fault. The button opens the Agent Brief.
 */
function HelpNudge({ nudge, canOpenBrief, onOpenBrief }: { nudge: string; canOpenBrief: boolean; onOpenBrief: () => void }) {
  const t = TONE_STYLE.info;
  return (
    <section aria-label="Airis Can Help" data-airis-help style={{ margin: "0 14px", background: t.bg, border: `1.5px solid ${t.line}`, borderRadius: 14, padding: "10px 16px", fontSize: 14.5, color: "var(--ink)", display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
      <h2 style={{ margin: 0, fontSize: 16, lineHeight: "24px", fontWeight: 700, color: "var(--status-info-ink)", display: "flex", alignItems: "center", gap: 6 }}><Sparkle size={15} />Airis Can Help</h2>
      <span>{nudge}</span>
      {canOpenBrief && <Button variant="secondary" onClick={onOpenBrief} style={{ minHeight: 40, borderRadius: 999, padding: "0 18px" }}>Open Agent Brief</Button>}
    </section>
  );
}

export function AirisColumn({ onInquiryAction, busy, chatSelected, panel, journey, caseState, onOpenCase, onRetry, chatId, view, setView, tick, updated, onPanel, consolidationOn, waitingNoteHeld, onSendSuggested, struggle = null, assist = null, onAssistFeedback }: {
  onInquiryAction: (type: "verify_identity" | "request_authorisation", inquiry: number) => void; busy: boolean;
  chatSelected: boolean; panel: Loadable<AirisPanel>; journey: Loadable<Journey>; caseState: CaseState; onOpenCase: (a: "new" | "reopen" | "follow_up") => void; onRetry: () => void;
  chatId: string | null; view: AssistView; setView: (v: AssistView) => void; tick: number; updated: boolean; onPanel: (p: AirisPanel) => void;
  consolidationOn: boolean; waitingNoteHeld: boolean; onSendSuggested: (text: string) => void;
  /** ChatDetail.struggle: only its agentNudge is shown to the agent. */
  struggle?: StruggleAssessment | null;
  /** ChatDetail.assist (5.8): help Airis offered without being asked. Feedback goes to POST /v1/chats/{id}/assist/feedback. */
  assist?: AssistOffer | null; onAssistFeedback?: (offerId: string, action: AssistAction) => void;
}) {
  // Each feedback action goes once per offer; a dismissed offer stays hidden on this screen until Airis offers again.
  const [sentFeedback, setSentFeedback] = useState<ReadonlySet<string>>(new Set());
  const offer = chatSelected && assist && !sentFeedback.has(feedbackKey(assist.offerId, "dismissed")) ? assist : null;
  const feedback = (action: AssistAction) => {
    if (!assist || !shouldSendFeedback(sentFeedback, assist.offerId, action)) return;
    setSentFeedback((s) => new Set(s).add(feedbackKey(assist.offerId, action)));
    onAssistFeedback?.(assist.offerId, action);
  };
  const column = useRef<HTMLElement>(null);
  const p = panel.data;
  const abuseCritical = !!p?.abuse && (p.abuse.warnings >= 2 || p.closed?.reason === "abuse_policy");
  const session = useSession();
  // Gold Cases are not part of Live, so there is nothing to nominate to.
  const canNominate = session?.world !== "ewallet" && !!session?.permissions?.includes("gold_case.submit");
  const [timeline, setTimeline] = useState(false);
  useEffect(() => { setTimeline(false); }, [chatId]);
  const opened = chatSelected && !!chatId && view.kind !== "brief";
  const backLabel = (v: AssistView) => (v.kind === "playbook" ? "Back to Playbook" : "Back to Agent Brief");
  const open = (v: AssistView) => setView(v);
  const tag = view.kind === "playbook" ? "Playbook" : view.kind === "article" ? "Article" : view.kind === "gold" ? "Gold Case" : null;
  const nudge = chatSelected ? struggle?.agentNudge ?? null : null;
  const openBrief = () => {
    setView({ kind: "brief" });
    setTimeout(() => column.current?.querySelector<HTMLElement>("[aria-label='Agent Brief']")?.scrollIntoView({ block: "start", behavior: "smooth" }), 60);
  };
  return (
    <aside ref={column} aria-label="Airis" className="wb-col" style={{ background: "var(--surface-airis)", borderLeft: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 10, paddingBottom: 14 }}>
      <div className="pb-head" style={{ padding: "14px 18px 6px", flexWrap: "wrap" }}>
        <img src={airisLogo} alt="Airis" style={{ height: 34, width: "auto" }} />
        {opened && tag ? (<><span className="pb-div" aria-hidden="true" /><span className="pb-tag">{tag}</span></>)
          : <span style={{ fontSize: 14, color: "var(--muted-on-lavender)" }}>{chatSelected ? "Reading this chat and checking every message" : "Waiting for a chat"}</span>}
      </div>
      {offer && !opened && chatId && (
        <AssistCard offer={offer} nudge={nudge} onFeedback={feedback}
          onOpenGold={(id) => open({ kind: "gold", id, back: { kind: "brief" } })} onOpenPlaybook={(id) => open({ kind: "playbook", id })} onOpenArticle={(id) => open({ kind: "article", id, back: { kind: "brief" } })} />
      )}
      {nudge && !offer && <HelpNudge nudge={nudge} canOpenBrief={!!p && !!(p.brief || p.handover)} onOpenBrief={openBrief} />}
      {opened && chatId && view.kind === "playbook" && (
        <PlaybookView chatId={chatId} playbookId={view.id} tick={tick} onBack={() => open({ kind: "brief" })} onArticle={(id) => open({ kind: "article", id, back: view })} onGold={(id) => open({ kind: "gold", id, back: view })} onPanel={onPanel} />
      )}
      {opened && chatId && view.kind === "article" && <ArticleView id={view.id} backLabel={backLabel(view.back)} onBack={() => open(view.back)} />}
      {opened && chatId && view.kind === "gold" && <GoldCaseView chatId={chatId} id={view.id} backLabel={backLabel(view.back)} onBack={() => open(view.back)} onArticle={(id) => open({ kind: "article", id, back: view })} />}
      {!opened && (
        <>
          {!chatSelected && <StateMessage kind="empty" title="No Chat Selected" text="Pick a chat and Airis shows its checks here." />}
          {chatSelected && panel.state === "loading" && !p && <StateMessage kind="loading" title="Loading the Airis Panel" />}
          {chatSelected && panel.state === "unavailable" && <Card title="Airis Panel" right="Not available yet">Airis checks for this chat appear here once the live logic is switched on.</Card>}
          {chatSelected && panel.state === "error" && !p && <StateMessage kind="error" title="Could Not Load the Airis Panel" text="The Airis API did not answer." onRetry={onRetry} />}
          {p?.reader && <ReaderCard reader={p.reader} />}
          {p?.inquiry && <InquiryCard q={p.inquiry} busy={busy} onAct={onInquiryAction} />}
          {p && (p.brief || p.handover) && (
            <AgentBriefCard brief={p.brief} handover={p.handover} updated={updated} timelineOpen={timeline} onToggleTimeline={() => setTimeline((v) => !v)}
              onOpenArticle={(id) => open({ kind: "article", id, back: { kind: "brief" } })} onOpenPlaybook={(id) => open({ kind: "playbook", id })}>
              {timeline && <div style={{ marginInline: -14 }}><JourneyCard journey={journey} onRetry={onRetry} /></div>}
            </AgentBriefCard>
          )}
          {chatSelected && <CaseCheckCard journey={journey} panel={p} caseState={caseState} onOpenCase={onOpenCase} onRetry={onRetry} />}
          {p?.abuse && (
            <Card title={`Abuse Intervention · ${p.abuse.title}`} tone={abuseCritical ? "critical" : p.abuse.warnings >= 1 ? "alert" : "watch"}
              right={<StatusPill tone={abuseCritical ? "critical" : p.abuse.warnings >= 1 ? "alert" : "watch"} blink={abuseCritical}>{p.abuse.status}</StatusPill>}>
              {p.abuse.detail}{p.abuse.incidentId ? `\nIncident: ${p.abuse.incidentId}` : ""}
            </Card>
          )}
          {p?.support && (
            <Card title="Agent Support Check" tone="critical" right={<StatusPill tone="critical" blink>Supervisor alerted</StatusPill>}>{p.support}</Card>
          )}
      {p && (
        <>
          <Card title="Identity Verification" tone={!p.verification.required ? "neutral" : p.verification.verified ? "ok" : "watch"} right={`${p.verification.passed} of ${p.verification.of}`}>
            {!p.verification.required ? "No identity check needed for this request." : p.verification.verified ? "Verified by Airis. The agent sees the result, never the answers." : "Waiting for the customer to pass three approved questions."}
          </Card>
          {p.task && <Card title="Tasks" tone={p.verification.verified || p.closed ? "ok" : "watch"}>{`${p.task.title}\n${p.task.detail}`}</Card>}
          {p.suggestedReply && (
            <Card title="Advice for You" tone="watch">
              <span style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start", whiteSpace: "pre-line" }}>
                <span>{`Suggested Reply\n${p.suggestedReply}`}</span>
                {consolidationOn && <StatusPill tone="info">One Reply · Greeting, Context and Answer</StatusPill>}
                {consolidationOn && waitingNoteHeld && <Button onClick={() => onSendSuggested(p.suggestedReply ?? "")} style={{ borderRadius: 999, padding: "0 20px" }}>Send as One Reply</Button>}
              </span>
            </Card>
          )}
          {p.scenario && <Card title="Scenario Identified" tone="ok" right={pct(p.scenario.confidence)}>{`${p.scenario.name}\nAiris names a scenario once confidence reaches 85%.`}</Card>}
          <Card title="Emotion Trend" right={p.emotion ? <StatusPill tone={emotionTone(p.emotion)}>{p.emotion}</StatusPill> : "Not read yet"} />
          {p.ticketDraft && <Card title="Ticket · Airis Draft" tone="ok" right={p.closed ? "Saved" : "Draft"}>{p.ticketDraft}</Card>}
          {p.closed && (
            <Card title="Chat Closed" tone="neutral" right={p.closed.label}>
              {[p.closed.caseAction && `Case: ${caseActionLabel(p.closed.caseAction)}`, p.closed.ticketId && `Ticket: ${p.closed.ticketId}`, p.closed.linkedTicket && `Linked to: ${p.closed.linkedTicket}`, p.closed.incidentId && `Incident: ${p.closed.incidentId}`].filter(Boolean).join("\n")}
              {canNominate && p.closed.reason === "resolved" && p.closed.ticketId && (
                <span style={{ display: "block", marginTop: 8 }}>
                  <Link to={`/gold-cases/new?sourceType=resolved_case&sourceRef=${encodeURIComponent(p.closed.ticketId)}`} style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 18px", borderRadius: 999, background: "var(--purple)", color: "#fff", fontWeight: 600, textDecoration: "none" }}>Nominate as Gold Case</Link>
                </span>
              )}
            </Card>
          )}
          {p.surveyOnClose && <Card title="Caira Survey" tone={toneOf(p.surveyOnClose.tone)} right={p.surveyOnClose.status}>{p.surveyOnClose.explanation}</Card>}
        </>
      )}
        </>
      )}
    </aside>
  );
}
