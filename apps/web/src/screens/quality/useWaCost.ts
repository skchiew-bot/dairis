import { useCallback, useEffect, useRef, useState } from "react";
import type { WaBaseline, WaLiveBaseline, WaLiveOverview, WaLiveReconciliation, WaLiveRoi, WaOverview, WaReconciliation, WaRoi } from "@dairis/contracts";
import { getWaBaseline, getWaLiveBaseline, getWaLiveOverview, getWaLiveReconciliation, getWaLiveRoi, getWaOverview, getWaReconciliation, getWaRoi, listWaInterventions, listWaLlmCalls, listWaServiceMessages } from "../../api/client";
import type { z } from "zod";
import type { WaInterventionList, WaLlmCallList, WaServiceMessageList } from "@dairis/contracts";
import { idle, settle, type Loadable } from "../shared/load";

export type LogKind = "interventions" | "llm-calls" | "service-messages";
export type LogFilters = Record<string, string>;
type Rows = z.infer<typeof WaInterventionList> | z.infer<typeof WaLlmCallList> | z.infer<typeof WaServiceMessageList>;

/** The three logs (paged, filtered). The API serves the session's world, so the same hook serves the Simulator and Live. */
function useWaLogs(active: boolean) {
  const [log, setLog] = useState<LogKind>("interventions");
  const [filters, setFilters] = useState<LogFilters>({});
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Loadable<Rows>>(idle());
  const seq = useRef(0);

  const loadRows = useCallback(async () => {
    const n = ++seq.current;
    const q = { ...filters, page };
    const r = log === "interventions" ? await listWaInterventions(q) : log === "llm-calls" ? await listWaLlmCalls(q) : await listWaServiceMessages(q);
    if (n !== seq.current) return;
    setRows((p) => settle(r as never, p));
  }, [log, filters, page]);
  useEffect(() => { if (active) void loadRows(); }, [active, loadRows]);

  const setFilter = (key: string, value: string) => { setPage(1); setFilters((f) => { const n = { ...f }; if (value) n[key] = value; else delete n[key]; return n; }); };
  // Rows of one log must never render in another log's table, so they are dropped together with the switch.
  const openLog = (k: LogKind, f: LogFilters = {}) => { if (k !== log) setRows(idle()); setLog(k); setFilters(f); setPage(1); };
  return { log, openLog, filters, setFilter, page, setPage, rows, reloadRows: loadRows };
}
export type WaLogs = ReturnType<typeof useWaLogs>;

/** Data for the WhatsApp Cost tab. Every figure comes from the API; React only chooses what to ask for. */
export function useWaCost(active: boolean) {
  const [queue, setQueue] = useState("");
  const [overview, setOverview] = useState<Loadable<WaOverview>>(idle());
  const [roi, setRoi] = useState<Loadable<WaRoi>>(idle());
  const [baseline, setBaseline] = useState<Loadable<WaBaseline>>(idle());
  const [recon, setRecon] = useState<Loadable<WaReconciliation>>(idle());
  const logs = useWaLogs(active);

  const loadOverview = useCallback(async () => { const r = await getWaOverview(queue || undefined); setOverview((p) => settle(r, p)); }, [queue]);

  useEffect(() => {
    if (!active) return;
    void getWaRoi().then((r) => setRoi((p) => settle(r, p)));
    void getWaBaseline().then((r) => setBaseline((p) => settle(r, p)));
    void getWaReconciliation().then((r) => setRecon((p) => settle(r, p)));
  }, [active]);
  useEffect(() => { if (active) void loadOverview(); }, [active, loadOverview]);

  return { queue, setQueue, overview, roi, baseline, recon, ...logs };
}

/** Data for the WhatsApp Cost tab in a Live session: measured Live figures only, from the same routes. */
export function useWaCostLive(active: boolean) {
  const [overview, setOverview] = useState<Loadable<WaLiveOverview>>(idle());
  const [spend, setSpend] = useState<Loadable<WaLiveRoi>>(idle());
  const [baseline, setBaseline] = useState<Loadable<WaLiveBaseline>>(idle());
  const [recon, setRecon] = useState<Loadable<WaLiveReconciliation>>(idle());
  const logs = useWaLogs(active);

  useEffect(() => {
    if (!active) return;
    void getWaLiveOverview().then((r) => setOverview((p) => settle(r, p)));
    void getWaLiveRoi().then((r) => setSpend((p) => settle(r, p)));
    void getWaLiveBaseline().then((r) => setBaseline((p) => settle(r, p)));
    void getWaLiveReconciliation().then((r) => setRecon((p) => settle(r, p)));
  }, [active]);

  return { overview, spend, baseline, recon, ...logs };
}
