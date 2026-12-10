import { useCallback, useEffect, useRef, useState } from "react";
import type { AirisPanel, ArticulatedSend, Event, Journey } from "@dairis/contracts";
import { addInquiry, keepArticulator, askAboutAnotherAccount, requestDemoEmail, chatAction, getAgent, selectInquiry, getReplyConsolidation, holdCancel, holdSend, closeChat, getAirisPanel, getChat, getJourney, listChats, setCustomerQuiet, openCase, revealField, sendMessage, setAgentStatus, setWaiting } from "../../api/client";
import type { ChatDetailT, ChatSummaryT, CloseReason, FieldName, SendMessageResponseT } from "../../api/types";
import { postAssistFeedback } from "../../api/client";
import { sendOutcome, showsOwnCard, type SendExtras, type SendOutcome } from "./sendFlow";
import { waitingBody } from "./pendingView";

export type Loadable<T> = { state: "idle" | "loading" | "ready" | "unavailable" | "error"; data: T | null; error?: string };
const idle = <T,>(): Loadable<T> => ({ state: "idle", data: null });

/** Which view the Airis column shows for a chat. The conversation and the draft are never touched by switching. */
export type AssistView =
  | { kind: "brief" }
  | { kind: "playbook"; id: string }
  | { kind: "article"; id: string; back: AssistView }
  | { kind: "gold"; id: string; back: AssistView };
const BRIEF: AssistView = { kind: "brief" };

export type Revealed = { chatId: string; inquiry: number; field: FieldName; value: string; until: number };

/** Find an Account: closed, or open with an optional query to search straight away (the Look Up hint passes the message). */
export type Finder = { open: boolean; key: number; query: string; messageId: string | null };
const FINDER_CLOSED: Finder = { open: false, key: 0, query: "", messageId: null };

/** All Workbench data and actions. It renders what the API returns and refetches on events; it decides nothing. */
export function useWorkbench(agentId: string) {
  const [chats, setChats] = useState<ChatSummaryT[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Loadable<ChatDetailT>>(idle());
  const [panel, setPanel] = useState<Loadable<AirisPanel>>(idle());
  const [journey, setJourney] = useState<Loadable<Journey>>(idle());
  // Shown until the API answers; every value after that comes from GET /v1/agents/:id.
  const [agent, setAgent] = useState<{ status: "available" | "offline"; since: number; maxSlots: number; usedSlots: number }>({ status: "offline", since: Date.now(), maxSlots: 3, usedSlots: 0 });
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [revealNote, setRevealNote] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waitingNote, setWaitingNote] = useState<string | null>(null);
  // Send stays locked this long after a click (LM5). The API's setting; 2 s until it answers.
  const [debounceSeconds, setDebounceSeconds] = useState(2);
  const [chatsError, setChatsError] = useState<string | null>(null);
  /** Live: the inbox line the API sends while the daily AI budget is used up. */
  const [chatsNotice, setChatsNotice] = useState<string | null>(null);
  const [finder, setFinder] = useState<Finder>(FINDER_CLOSED);
  const [caseState, setCaseState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  const [views, setViews] = useState<Record<string, AssistView>>({});
  const [fresh, setFresh] = useState<Record<string, boolean>>({});
  const [tick, setTick] = useState(0);
  const seenKey = useRef<Record<string, string | null>>({});

  const selected = useRef<string | null>(null);
  selected.current = selectedId;
  const seq = useRef({ detail: 0, panel: 0, journey: 0 });

  const loadAgent = useCallback(async () => {
    const r = await getAgent(agentId);
    if (r.ok) setAgent({ status: r.data.status, since: Date.parse(r.data.statusSince) || Date.now(), maxSlots: r.data.maxSlots, usedSlots: r.data.usedSlots });
  }, [agentId]);

  const loadChats = useCallback(async () => {
    // All chats, not only this agent's: queued chats have no agent yet and wait in Kept Warm By AI.
    const r = await listChats();
    if (r.ok) { setChats(r.data.chats); setChatsNotice(r.data.notice); setChatsError(null); }
    else setChatsError(r.error);
  }, []);

  const loadPanel = useCallback(async (id: string) => {
    const n = ++seq.current.panel;
    const r = await getAirisPanel(id);
    if (n !== seq.current.panel || selected.current !== id) return;
    if (r.ok) setPanel({ state: "ready", data: r.data });
    else setPanel((p) => (r.unavailable ? { state: "unavailable", data: null } : { state: "error", data: p.data, error: r.error }));
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    const n = ++seq.current.detail;
    const r = await getChat(id);
    if (n !== seq.current.detail || selected.current !== id) return;
    if (r.ok) setDetail({ state: "ready", data: r.data });
    else setDetail((d) => ({ state: "error", data: d.data?.id === id ? d.data : null, error: r.error }));
  }, []);

  const loadJourney = useCallback(async (customerId: string, chatId: string) => {
    const n = ++seq.current.journey;
    const r = await getJourney(customerId);
    if (n !== seq.current.journey || selected.current !== chatId) return;
    if (r.ok) setJourney({ state: "ready", data: r.data });
    else setJourney((j) => (r.unavailable ? { state: "unavailable", data: null } : { state: "error", data: j.data, error: r.error }));
  }, []);

  useEffect(() => { void loadChats(); void loadAgent(); }, [loadChats, loadAgent]);
  useEffect(() => { void getReplyConsolidation().then((r) => { if (r.ok) setDebounceSeconds(r.data.debounceSeconds); }); }, []);

  // Keep a valid selection: first chat in the list when nothing is chosen.
  useEffect(() => {
    if (!chats) return;
    if (selectedId && chats.some((c) => c.id === selectedId)) return;
    setSelectedId(chats[0]?.id ?? null);
  }, [chats, selectedId]);

  // The "Verify identity first" note is stale once the panel reports verified (the chat or the selected inquiry), the step moves on,
  // the holder authorises, or another inquiry is selected.
  const panelVerified = panel.data?.verification.verified ?? false;
  const panelStep = panel.data?.step ?? null;
  const inquiryKey = panel.data?.inquiry ? `${panel.data.inquiry.number}:${panel.data.inquiry.verified}:${panel.data.inquiry.authorisation}` : "1";
  useEffect(() => { setRevealNote(null); }, [panelVerified, panelStep, inquiryKey]);

  const customerId = chats?.find((c) => c.id === selectedId)?.customerId ?? null;
  useEffect(() => {
    setRevealed(null); setRevealNote(null); setActionNote(null); setWaitingNote(null); setFinder(FINDER_CLOSED); setCaseState({ busy: false, error: null });
    if (!selectedId) { setDetail(idle()); setPanel(idle()); setJourney(idle()); return; }
    setDetail((d) => (d.data?.id === selectedId ? d : { state: "loading", data: null }));
    setPanel({ state: "loading", data: null });
    setJourney({ state: "loading", data: null });
    void loadDetail(selectedId);
    void loadPanel(selectedId);
  }, [selectedId, loadDetail, loadPanel]);
  useEffect(() => { if (selectedId && customerId) void loadJourney(customerId, selectedId); }, [selectedId, customerId, loadJourney]);

  const refreshSelected = useCallback(() => {
    const id = selected.current;
    if (!id) return;
    void loadDetail(id);
    void loadPanel(id);
    setTick((n) => n + 1);
  }, [loadDetail, loadPanel]);

  const timer = useRef<ReturnType<typeof setTimeout>>();
  const onEvent = useCallback((e: Event) => {
    // Gold Cases: an approval, withdrawal or suspension changes the guidance. Refetch the panel for the open chat.
    if (e.type === "guidance.updated") { const id = selected.current; if (id) { void loadPanel(id); setTick((n) => n + 1); } return; }
    // Reply consolidation: a hold was added, merged, delivered or cancelled. The open chat refetches below; the inbox row may have changed too.
    if (e.type === "reply.hold_changed") { clearTimeout(timer.current); timer.current = setTimeout(() => void loadChats(), 120); }
    if (e.type === "agent.status_changed" || e.type === "chat.assigned" || e.type === "chat.closed") void loadAgent();
    const chatId = "chatId" in e ? e.chatId : null;
    // chat.waiting_changed and chat.reminder_sent are chat.* events, so they refetch the inbox here.
    // Demo Control Center: a new run reset the Simulator world, so the open chat is gone and the inbox starts empty.
    if (e.type === "demo.run_started") { setSelectedId(null); void loadAgent(); }
    const inboxEvent = e.type.startsWith("chat.") || e.type === "agent.status_changed" || e.type === "message.received" || e.type.startsWith("airis.") || e.type === "demo.run_started";
    if (inboxEvent) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void loadChats(), 120);
    }
    if (chatId && chatId === selected.current) {
      refreshSelected();
      if (e.type === "airis.updated" || e.type === "chat.closed") { const cid = detailCustomer.current; if (cid) void loadJourney(cid, chatId); }
    }
  }, [loadAgent, loadChats, refreshSelected, loadJourney, loadPanel]);
  const detailCustomer = useRef<string | null>(null);
  detailCustomer.current = customerId;

  // Re-mask after the TTL.
  useEffect(() => {
    if (!revealed) return;
    const ms = Math.max(0, revealed.until - Date.now());
    const t = setTimeout(() => setRevealed(null), ms);
    return () => clearTimeout(t);
  }, [revealed]);

  const refreshAll = useCallback(() => { void loadAgent(); void loadChats(); refreshSelected(); }, [loadAgent, loadChats, refreshSelected]);

  const toggleStatus = async () => {
    const next = agent.status === "available" ? "offline" : "available";
    setBusy(true);
    const r = await setAgentStatus(agentId, next);
    setBusy(false);
    if (r.ok) {
      void loadAgent();
      void loadChats();
    } else setActionNote(r.error);
  };

  const note = (r: { ok: boolean; error?: string; unavailable?: boolean }) => {
    setActionNote(r.ok ? null : r.unavailable ? "Not available yet" : r.error ?? "That did not work.");
  };

  /**
   * Returns the API's answer, sorted (sendFlow.ts), so the composer can show the consolidation notice, validation, advice, or the
   * cooldown and burst refusals with the agent's choices. null when there was nothing to send. `extras` carries the agent's
   * choice on a resend (pauseOverride, ignoreBurst, acknowledgeWarnings, advice); each is the agent's own button press.
   */
  const send = async (text: string, useRewrite = false, sendAnyway = false, articulated?: ArticulatedSend, skipNextStep = false, extras: SendExtras = {}): Promise<SendOutcome | null> => {
    const id = selected.current;
    if (!id || !text.trim()) return null;
    setBusy(true);
    const r = await sendMessage(id, { text, ...(useRewrite ? { useRewrite: true } : {}), ...(sendAnyway ? { sendAnyway: true } : {}), ...(skipNextStep ? { skipNextStep: true } : {}), ...(articulated ? { articulated } : {}), ...extras });
    setBusy(false);
    const outcome = sendOutcome(r);
    // The cooldown card (with reasons) and the burst note show the API's message themselves; every other refusal uses the usual line.
    if (showsOwnCard(outcome)) setActionNote(null); else note(r);
    refreshSelected();
    void loadChats();
    return outcome;
  };

  /** Proactive assistance (5.8): the agent opened, used or dismissed what Airis offered. The API audits it; nothing else changes here. */
  const assistFeedback = async (offerId: string, action: "opened" | "used" | "dismissed") => {
    const id = selected.current;
    if (!id) return;
    const r = await postAssistFeedback(id, { offerId, action });
    if (!r.ok && !r.unavailable) setActionNote(r.error);
  };

  /** Keep Mine: the API records that the agent kept this draft as written. */
  const keepMine = async (draftHash: string) => {
    const id = selected.current;
    if (!id) return;
    await keepArticulator(id, draftHash);
  };

  /** Pending party (5.4): the API stores it, with the note for a dependency; the chat and the inbox are fetched again. A 409 shows its message beside the composer buttons. */
  const setWaitingOn = async (on: "agent" | "customer" | "internal" | "external", partyNote?: string) => {
    const id = selected.current;
    if (!id) return;
    setBusy(true);
    setWaitingNote(null);
    const body = waitingBody(on, partyNote);
    const r = await setWaiting(id, body.waitingOn, body.note);
    setBusy(false);
    if (!r.ok) setWaitingNote(r.unavailable ? "Not available yet" : r.error);
    refreshSelected();
    void loadChats();
  };

  /** Send Now on the held reply. */
  const sendHeldNow = async () => {
    const id = selected.current;
    if (!id) return;
    setBusy(true);
    const r = await holdSend(id);
    setBusy(false);
    note(r);
    refreshSelected();
    void loadChats();
  };

  /** Edit on the held reply: the API cancels the hold and returns the text for the composer. */
  const editHeld = async (): Promise<string | null> => {
    const id = selected.current;
    if (!id) return null;
    setBusy(true);
    const r = await holdCancel(id);
    setBusy(false);
    note(r);
    refreshSelected();
    return r.ok ? r.data.composerText : null;
  };

  const act = async (type: "verify_identity" | "pulse_check" | "request_authorisation", inquiry?: number) => {
    const id = selected.current;
    if (!id) return;
    setBusy(true);
    const r = await chatAction(id, type, inquiry);
    setBusy(false);
    note(r);
    if (r.ok) setPanel({ state: "ready", data: r.data.panel });
    refreshSelected();
  };

  const close = async (reason: CloseReason) => {
    const id = selected.current;
    if (!id) return;
    setBusy(true);
    const r = await closeChat(id, reason);
    setBusy(false);
    note(r);
    refreshSelected();
    void loadChats();
  };

  /** Demo control (Simulator mode): the customer stops or starts replying. */
  const setQuiet = async (quiet: boolean) => {
    const id = selected.current;
    if (!id) return;
    setBusy(true);
    const r = await setCustomerQuiet(id, quiet);
    setBusy(false);
    note(r);
    refreshSelected();
    void loadChats();
  };

  /** Primary action of the Case Check card. The API checks the action matches its recommendation. */
  const openCaseAction = async (action: "new" | "reopen" | "follow_up") => {
    const id = selected.current;
    if (!id) return;
    setCaseState({ busy: true, error: null });
    const r = await openCase(id, action);
    if (selected.current !== id) return;
    setCaseState({ busy: false, error: r.ok ? null : r.unavailable ? "Not available yet" : r.error });
    if (r.ok) { void loadPanel(id); if (customerId) void loadJourney(customerId, id); }
  };

  const view: AssistView = (selectedId ? views[selectedId] : undefined) ?? BRIEF;
  const setView = (v: AssistView) => {
    const id = selected.current;
    if (!id) return;
    setViews((m) => ({ ...m, [id]: v }));
    if (v.kind === "playbook") setFresh((m) => ({ ...m, [id]: false }));
  };

  // "Updated" shows on the recommended playbook only when the recommendation changes for this chat, never on every message.
  const briefKey = panel.data?.brief?.recommendationKey ?? null;
  const panelChat = panel.data?.chatId ?? null;
  useEffect(() => {
    if (!panelChat) return;
    const prev = seenKey.current[panelChat];
    seenKey.current[panelChat] = briefKey;
    if (prev !== undefined && prev !== briefKey && briefKey !== null) setFresh((m) => ({ ...m, [panelChat]: true }));
  }, [panelChat, briefKey]);

  const retryInbox = () => { setChatsError(null); void loadChats(); };
  const retryConversation = () => { const id = selected.current; if (!id) return; setDetail((d) => (d.data ? d : { state: "loading", data: null })); void loadDetail(id); };
  const retryAiris = () => { const id = selected.current; if (!id) return; setPanel((p) => ({ ...p, state: "loading" })); setJourney((j) => ({ ...j, state: "loading" })); void loadPanel(id); if (customerId) void loadJourney(customerId, id); };

  const reveal = async (field: FieldName, inquiry = 1) => {
    const id = selected.current;
    if (!id) return;
    setRevealNote(null);
    const r = await revealField(id, field, inquiry);
    if (r.ok) setRevealed({ chatId: id, inquiry, field, value: r.data.value, until: Date.now() + r.data.ttlSeconds * 1000 });
    else {
      setRevealed(null);
      setRevealNote(r.status === 403 ? "Verify identity first" : r.unavailable ? "Not available yet" : r.error);
    }
  };

  /** Selects an inquiry through the API; the answer is that inquiry's Airis panel. */
  const chooseInquiry = async (number: number) => {
    const id = selected.current;
    if (!id) return;
    setRevealed(null); setRevealNote(null);
    const r = await selectInquiry(id, number);
    note(r);
    if (r.ok && selected.current === id) setPanel({ state: "ready", data: r.data });
    void loadDetail(id);
  };
  /** Adds the found account as the next inquiry. The API answers with the whole chat, with the new inquiry selected. */
  const addFoundInquiry = async (body: { ref: string; topic: string; messageId?: string }): Promise<string | null> => {
    const id = selected.current;
    if (!id) return "No chat is open.";
    const r = await addInquiry(id, body);
    if (!r.ok) return r.unavailable ? "Not available yet" : r.error;
    if (selected.current === id) { setDetail({ state: "ready", data: r.data }); setFinder(FINDER_CLOSED); setRevealed(null); setRevealNote(null); void loadPanel(id); }
    void loadChats();
    return null;
  };
  const openFinder = (prefill?: { query: string; messageId: string | null }) => setFinder((f) => ({ open: true, key: f.key + 1, query: prefill?.query ?? "", messageId: prefill?.messageId ?? null }));
  const closeFinder = () => setFinder(FINDER_CLOSED);
  /** Demo control (Simulator mode): Customer Sends an Email (Demo). The email arrives through the Email route and is assigned without a slot. */
  const sendDemoEmail = async () => {
    setBusy(true);
    const r = await requestDemoEmail();
    setBusy(false);
    note(r);
    void loadChats();
  };
  /** Demo control (Simulator mode): the simulated customer asks about another account. */
  const askAnother = async () => {
    const id = selected.current;
    if (!id) return;
    setBusy(true);
    const r = await askAboutAnotherAccount(id);
    setBusy(false);
    note(r);
    refreshSelected();
    void loadChats();
  };

  return { finder, openFinder, closeFinder, chooseInquiry, addFoundInquiry, askAnother, sendDemoEmail, chats, chatsError, chatsNotice, caseState, view, setView, tick, recommendationUpdated: selectedId ? !!fresh[selectedId] : false, setPanelData: (p: AirisPanel) => setPanel({ state: "ready", data: p }), openCaseAction, retryInbox, retryConversation, retryAiris, selectedId, select: setSelectedId, detail, panel, journey, agent, revealed, revealNote, actionNote, busy, onEvent, refreshAll, toggleStatus, send, assistFeedback, keepMine, setWaitingOn, waitingNote, sendHeldNow, editHeld, debounceSeconds, act, close, setQuiet, reveal };
}
