import { useEffect, useRef, useState } from "react";
import "./workbench.css";
import { useActivityCollector } from "../../activity/useActivityCollector";
import { useSession } from "../../api/session";
import { useEventStream } from "../../api/events";
import { navigate } from "../../router";
import { useDisplaySettings } from "../../ui";
import { StateMessage } from "./StateMessage";
import { ScreenHeader } from "../../shell/ScreenHeader";
import { ApiBarConnected } from "../../shell/ApiBarConnected";
import { AirisColumn } from "./AirisColumn";
import { Conversation } from "./Conversation";
import { Inbox } from "./Inbox";
import { FindAccountPanel } from "./FindAccountPanel";
import { useWorkbench } from "./useWorkbench";
import type { StreamState } from "../../api/events";

const STREAM_LABEL: Record<StreamState, string> = { connecting: "Connecting", open: "Live", retrying: "Reconnecting" };

/** A quiet connection indicator for the header while the raw API bar is hidden. */
function Connection({ stream }: { stream: StreamState }) {
  return (
    <span role="status" aria-label={`Connection ${STREAM_LABEL[stream]}`} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--on-chrome-3)", whiteSpace: "nowrap" }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: stream === "open" ? "#7FD6A4" : "#F2C14E" }} />
      {STREAM_LABEL[stream]}
    </span>
  );
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

function StatusControl({ available, since, busy, onToggle }: { available: boolean; since: number; busy: boolean; onToggle: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!available) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [available]);
  return (
    <button type="button" aria-pressed={available} disabled={busy} onClick={onToggle}
      style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 44, border: "1px solid var(--purple-200)", borderRadius: 999, padding: "4px 16px", fontWeight: 700, fontSize: 14, background: available ? "var(--status-ok-bg)" : "var(--status-neutral-bg)", color: available ? "var(--status-ok-ink)" : "var(--status-neutral-ink)" }}>
      <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: "50%", background: available ? "var(--status-ok-strong)" : "#6B6C6E" }} />
      {available ? "Available" : "Offline · Go Available"}
      {available && <span style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{mmss(Math.max(0, Math.floor((now - since) / 1000)))}</span>}
    </button>
  );
}

export function Workbench() {
  const session = useSession();
  useEffect(() => { if (!session) navigate("/"); }, [session]);
  if (!session) return null;
  return <Screen agentId={session.agentId} agentName={session.agentName} token={session.token} />;
}

function Screen({ agentId, agentName, token }: { agentId: string; agentName: string; token: string }) {
  const wb = useWorkbench(agentId);
  const stream = useEventStream(token, agentId, wb.onEvent);
  const { detail, panel, journey } = wb;
  const { apiActivityVisible } = useDisplaySettings();
  // Agent Activity: raw focus signals for the chat on screen. The reply box reports only whether it is empty.
  const root = useRef<HTMLDivElement>(null);
  const [draftEmpty, setDraftEmpty] = useState(true);
  useActivityCollector({ surface: "workbench", chatId: wb.selectedId, draftEmpty, root });
  const openDetail = detail.data && detail.data.id === wb.selectedId ? detail.data : null;

  // After a reconnect, catch up on anything missed.
  const { refreshAll } = wb;
  useEffect(() => { if (stream === "open") refreshAll(); }, [stream, refreshAll]);

  const available = wb.agent.status === "available";
  return (
    <div className="wb-root" ref={root}>
      <ScreenHeader>
        {!apiActivityVisible && <Connection stream={stream} />}
        <StatusControl available={available} since={wb.agent.since} busy={wb.busy} onToggle={wb.toggleStatus} />
      </ScreenHeader>
      <div className="wb-body">
        <Inbox chats={wb.chats} error={wb.chatsError} notice={wb.chatsNotice} onRetry={wb.retryInbox} selectedId={wb.selectedId} onSelect={wb.select} agentId={agentId} maxSlots={wb.agent.maxSlots} usedSlots={wb.agent.usedSlots} />
        <main className="wb-main">
          {!wb.selectedId || !detail.data ? (
            wb.selectedId && detail.state === "error" ? (
              <StateMessage kind="error" title="Could Not Open the Chat" text="The Airis API did not answer." onRetry={wb.retryConversation} />
            ) : wb.selectedId ? (
              <StateMessage kind="loading" title="Opening the Chat" text="One moment while the chat loads." />
            ) : (
              <StateMessage kind="empty" title={available ? "Waiting for a Chat" : "You Are Offline"} text={available ? "Airis starts reading and checking as soon as a chat is assigned." : "Set your status to Available and the chat simulator starts sending WhatsApp chats to your list."} />
            )
          ) : (
            <Conversation detail={detail.data} panel={panel} revealed={wb.revealed} revealNote={wb.revealNote} actionNote={wb.actionNote} busy={wb.busy} agentName={agentName.split(" ")[0]}
              onReveal={wb.reveal} onSend={wb.send} onSendHeldNow={wb.sendHeldNow} onEditHeld={wb.editHeld} debounceSeconds={wb.debounceSeconds} onAct={wb.act} onClose={wb.close} onQuiet={wb.setQuiet}
              onSelectInquiry={(n) => void wb.chooseInquiry(n)} onAddInquiry={() => wb.openFinder()} onLookUp={(query, messageId) => wb.openFinder({ query, messageId })} onAnotherAccount={() => void wb.askAnother()} onDemoEmail={() => void wb.sendDemoEmail()} onKeep={(h) => void wb.keepMine(h)} onSetWaiting={(on, note) => void wb.setWaitingOn(on, note)} waitingNote={wb.waitingNote}
              onDraftEmpty={setDraftEmpty} onOpenChat={wb.select} />
          )}
        </main>
        <div className="wb-airis">
        <AirisColumn onInquiryAction={(t, n) => void wb.act(t, n)} busy={wb.busy} chatSelected={!!wb.selectedId} panel={panel} journey={journey} caseState={wb.caseState} onOpenCase={wb.openCaseAction} onRetry={wb.retryAiris} chatId={wb.selectedId} view={wb.view} setView={wb.setView} tick={wb.tick} updated={wb.recommendationUpdated} onPanel={wb.setPanelData} consolidationOn={!!detail.data?.consolidationOn} waitingNoteHeld={detail.data?.hold?.reason === "waiting_note"} onSendSuggested={(t) => void wb.send(t)} struggle={openDetail?.struggle ?? null}
          assist={openDetail?.assist ?? null} onAssistFeedback={(offerId, action) => void wb.assistFeedback(offerId, action)} />
          {wb.finder.open && wb.selectedId && detail.data && (
            <FindAccountPanel key={wb.finder.key} chatId={wb.selectedId} nextNumber={detail.data.inquiries.length + 1} initialQuery={wb.finder.query} initialMessageId={wb.finder.messageId}
              onClose={wb.closeFinder} onAdd={wb.addFoundInquiry} onOpenInquiry={(n) => void wb.chooseInquiry(n)} />
          )}
        </div>
      </div>
      {apiActivityVisible && <ApiBarConnected stream={stream} />}
    </div>
  );
}
