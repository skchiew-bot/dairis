import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Event, InteractionEffortDetail, MonitoringOverview } from "@dairis/contracts";
import { getChat, getMonitoringChat, getMonitoringOverview } from "../../api/client";
import type { ChatDetailT } from "../../api/types";
import { idle, settle, type Loadable } from "../shared/load";
import { debounce, isMonitoringEvent } from "./monitoringView";

/** How long a burst of events waits before one refetch. */
export const REFETCH_DEBOUNCE_MS = 500;

/**
 * Agent Monitoring data: the overview, the open interaction's detail, and the read-only transcript a Team Lead looks in on.
 * Everything comes from the API; events only say when to ask again.
 */
export function useMonitoring() {
  const [overview, setOverview] = useState<Loadable<MonitoringOverview>>({ state: "loading", data: null });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Loadable<InteractionEffortDetail>>(idle());
  const [lookInOpen, setLookInOpen] = useState(false);
  const [transcript, setTranscript] = useState<Loadable<ChatDetailT>>(idle());
  const selected = useRef<string | null>(null);
  selected.current = selectedId;
  const looking = useRef(false);
  looking.current = lookInOpen;
  const seq = useRef({ overview: 0, detail: 0, transcript: 0 });

  const loadOverview = useCallback(async () => {
    const n = ++seq.current.overview;
    const r = await getMonitoringOverview();
    if (n === seq.current.overview) setOverview((p) => settle(r, p));
  }, []);
  const loadDetail = useCallback(async (id: string) => {
    const n = ++seq.current.detail;
    const r = await getMonitoringChat(id);
    if (n !== seq.current.detail || selected.current !== id) return;
    setDetail((p) => settle(r, p.data?.chatId === id ? p : idle()));
  }, []);
  const loadTranscript = useCallback(async (id: string) => {
    const n = ++seq.current.transcript;
    const r = await getChat(id);
    if (n !== seq.current.transcript || selected.current !== id) return;
    setTranscript((p) => settle(r, p.data?.id === id ? p : idle()));
  }, []);

  useEffect(() => { void loadOverview(); }, [loadOverview]);
  useEffect(() => {
    if (!selectedId) { setDetail(idle()); return; }
    setDetail({ state: "loading", data: null });
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);
  useEffect(() => {
    if (!selectedId || !lookInOpen) { setTranscript(idle()); return; }
    setTranscript({ state: "loading", data: null });
    void loadTranscript(selectedId);
  }, [selectedId, lookInOpen, loadTranscript]);

  const refetchAll = useCallback(() => {
    void loadOverview();
    const id = selected.current;
    if (id) { void loadDetail(id); if (looking.current) void loadTranscript(id); }
  }, [loadOverview, loadDetail, loadTranscript]);
  const soon = useMemo(() => debounce(refetchAll, REFETCH_DEBOUNCE_MS), [refetchAll]);
  useEffect(() => () => soon.cancel(), [soon]);

  const onEvent = useCallback((e: Event) => { if (isMonitoringEvent(e)) soon.call(); }, [soon]);

  /** Opens the drawer on an interaction; `lookIn` opens it straight on the read-only transcript. */
  const open = useCallback((chatId: string, lookIn = false) => { setSelectedId(chatId); setLookInOpen(lookIn); }, []);
  const close = useCallback(() => { setSelectedId(null); setLookInOpen(false); }, []);

  return { overview, selectedId, detail, lookInOpen, setLookInOpen, transcript, open, close, onEvent, refetchAll, retryOverview: loadOverview };
}
