import { useCallback, useEffect, useRef, useState } from "react";
import type { AirisPanel, ApiHealthReport, ChatList, DemoChatView, DemoEvent, DemoRunState, DemoScenarioSets, DemoSetId, Event, InteractionEffortDetail, Trace } from "@dairis/contracts";
import type { z } from "zod";
import { getAirisPanelQuiet, getApiHealth, getDemoChat, getDemoEvents, getDemoRun, getDemoScenarioSets, getTrace, listChatsQuiet, sendDemoCustomerMessage, startDemoRun } from "../../api/client";
import { idle, settle, type Loadable } from "../shared/load";
import { mergeEvents, pickChat } from "./demoView";

/** The event stream and the selected chat refresh every 1.5 s, and at once on a server event. */
export const POLL_MS = 1500;
const HEALTH_MS = 5000;

type Chats = z.infer<typeof ChatList>;

/**
 * Data for the Demo Control Center. Everything comes from the Airis API: the sets, the run, the chats, the selected chat's view and
 * state, the Agent Brief, Effort to Resolution, the event stream and the API status. Nothing is worked out here.
 */
export function useDemoControl() {
  const [sets, setSets] = useState<Loadable<z.infer<typeof DemoScenarioSets>>>({ state: "loading", data: null });
  const [run, setRun] = useState<Loadable<DemoRunState>>(idle());
  const [chats, setChats] = useState<Loadable<Chats>>(idle());
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<Loadable<DemoChatView>>(idle());
  const [panel, setPanel] = useState<Loadable<AirisPanel>>(idle());
  const [effort, setEffort] = useState<Loadable<InteractionEffortDetail>>(idle());
  const [health, setHealth] = useState<Loadable<ApiHealthReport>>(idle());
  const [events, setEvents] = useState<DemoEvent[]>([]);
  const [eventsState, setEventsState] = useState<Loadable<true>>({ state: "loading", data: null });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [trace, setTrace] = useState<Loadable<Trace> & { id: string | null }>({ ...idle<Trace>(), id: null });
  const lastId = useRef<string | null>(null);
  const chosen = useRef<string | null>(null);
  chosen.current = selected;

  const loadRun = useCallback(async () => {
    const res = await getDemoRun();
    setRun((p) => settle(res, p));
  }, []);

  const loadChats = useCallback(async () => {
    const res = await listChatsQuiet();
    setChats((p) => settle(res, p));
    if (res.ok) setSelected((cur) => pickChat(res.data.chats, cur));
  }, []);

  const loadEvents = useCallback(async (fresh = false) => {
    if (fresh) lastId.current = null;
    const res = await getDemoEvents(lastId.current ?? undefined);
    if (!res.ok) {
      setEventsState({ state: res.unavailable ? "unavailable" : "error", data: null, error: res.error });
      return;
    }
    setEventsState({ state: "ready", data: true });
    lastId.current = res.data.lastId;
    setEvents((prev) => (fresh ? res.data.events : mergeEvents(prev, res.data.events)));
  }, []);

  const loadSelected = useCallback(async () => {
    const id = chosen.current;
    if (!id) {
      setView(idle());
      setPanel(idle());
      setEffort(idle());
      return;
    }
    // The effort comes with the demo chat view (demo.control), so a queued chat's effort shows too.
    const [v, p] = await Promise.all([getDemoChat(id), getAirisPanelQuiet(id)]);
    if (chosen.current !== id) return;
    setView((prev) => settle(v, prev.data?.state.chatId === id ? prev : idle()));
    setPanel((prev) => settle(p, prev.data?.chatId === id ? prev : idle()));
    const e = v.ok ? { ok: true as const, status: v.status, data: v.data.effort } : v;
    setEffort((prev) => settle(e, prev.data?.chatId === id ? prev : idle()));
  }, []);

  const loadHealth = useCallback(async () => {
    const res = await getApiHealth();
    setHealth((p) => settle(res, p));
  }, []);

  // First load: the sets, the run, the chats and the stream.
  useEffect(() => {
    void (async () => {
      const res = await getDemoScenarioSets();
      setSets((p) => settle(res, p));
    })();
    void loadRun();
    void loadChats();
    void loadEvents(true);
    void loadHealth();
  }, [loadRun, loadChats, loadEvents, loadHealth]);

  // A newly selected chat loads at once.
  useEffect(() => {
    setView(idle());
    setPanel(idle());
    setEffort(idle());
    void loadSelected();
  }, [selected, loadSelected]);

  // Polling: the stream, the chats and the selected chat every 1.5 s; the API status every 5 s.
  useEffect(() => {
    const t = setInterval(() => {
      void loadEvents();
      void loadChats();
      void loadSelected();
    }, POLL_MS);
    const h = setInterval(() => void loadHealth(), HEALTH_MS);
    return () => {
      clearInterval(t);
      clearInterval(h);
    };
  }, [loadEvents, loadChats, loadSelected, loadHealth]);

  /** A server event: refetch now rather than wait for the next poll. A new run starts the stream again. */
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const onEvent = useCallback(
    (e: Event) => {
      if (e.type === "demo.run_started") {
        setEvents([]);
        void loadRun();
        void loadEvents(true);
      }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void loadEvents();
        void loadChats();
        void loadSelected();
      }, 150);
    },
    [loadRun, loadEvents, loadChats, loadSelected],
  );

  const start = useCallback(
    async (setId: DemoSetId) => {
      setBusy(true);
      setNote(null);
      const res = await startDemoRun(setId);
      setBusy(false);
      if (!res.ok) {
        setNote(res.unavailable ? "Not available yet" : res.error);
        return;
      }
      setRun({ state: "ready", data: res.data });
      setSelected(null);
      setEvents([]);
      const sec = res.data.resetSec ?? 0;
      setNote(`Reset in ${sec >= 0.01 ? `${sec} s` : "under 0.01 s"}. Open the Agent Workbench and go Available to start the arrivals.`);
      void loadChats();
      void loadEvents(true);
    },
    [loadChats, loadEvents],
  );

  /** Type as the customer. Returns an error line, or null when the message went through. */
  const sendAsCustomer = useCallback(
    async (text: string): Promise<string | null> => {
      const id = chosen.current;
      if (!id) return "Pick a chat first.";
      setBusy(true);
      const res = await sendDemoCustomerMessage(id, text);
      setBusy(false);
      if (!res.ok) return res.unavailable ? "Not available yet" : res.error;
      void loadSelected();
      void loadEvents();
      return null;
    },
    [loadSelected, loadEvents],
  );

  /** A correlation id in the stream: everything that one request caused (GET /v1/observability/trace/{id}). */
  const openTrace = useCallback(async (id: string) => {
    setTrace({ state: "loading", data: null, id });
    const res = await getTrace(id);
    setTrace((p) => (p.id === id ? { ...settle(res, idle()), id } : p));
  }, []);
  const closeTrace = useCallback(() => setTrace({ ...idle<Trace>(), id: null }), []);

  return { sets, run, chats, selected, select: setSelected, view, panel, effort, health, events, eventsState, busy, note, start, sendAsCustomer, onEvent, trace, openTrace, closeTrace };
}
