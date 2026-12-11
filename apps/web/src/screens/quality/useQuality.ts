import { useCallback, useEffect, useRef, useState } from "react";
import type { ArticulatorQuality, CalibrationSummary, EvaluationDetail, Event, MeasuredBasis, QualityCoverage, QualityImprovements, QualityReviewQueue, QualityRouting, QualitySpend, ReviewQueueItem } from "@dairis/contracts";
import { getArticulatorQuality, getCoverage, getEvaluation, getImprovements, getRouting, getSpend, listReviews, submitReview } from "../../api/client";
import { idle, settle, type Loadable } from "../shared/load";

export const VOICE_EVALUATION_ID = "EV-88067";
export const QA_MIN = 1000;
export const QA_MAX = 20000;
export const QA_STEP = 500;
export const QA_DEFAULT = 4500;
export const inQaRange = (n: number) => Number.isInteger(n) && n >= QA_MIN && n <= QA_MAX;

/** The Live marker on a Quality and ROI response: null for the Simulator's (simulated) figures. */
export const measuredOf = (d: object | null | undefined): MeasuredBasis | null => (d && "measured" in d ? (d as { measured: MeasuredBasis }).measured : null);

/** Merge a fresh pending list into the cards already on screen: completed cards stay, new pending ones are added. */
export function mergeQueue(shown: ReviewQueueItem[], fresh: ReviewQueueItem[]): ReviewQueueItem[] {
  const out = shown.flatMap((s) => (s.status !== "pending" ? [s] : fresh.filter((f) => f.id === s.id)));
  for (const f of fresh) if (!out.some((o) => o.id === f.id)) out.push(f);
  return out;
}

/** All Quality and ROI data and actions. Every figure comes from the API; React only chooses what to ask for. */
export function useQuality(tab: string) {
  const [coverage, setCoverage] = useState<Loadable<QualityCoverage>>({ state: "loading", data: null });
  const [spend, setSpend] = useState<Loadable<QualitySpend>>({ state: "loading", data: null });
  const [routing, setRouting] = useState<Loadable<QualityRouting>>({ state: "loading", data: null });
  const [improvements, setImprovements] = useState<Loadable<QualityImprovements>>({ state: "loading", data: null });
  const [articulator, setArticulator] = useState<Loadable<ArticulatorQuality>>({ state: "loading", data: null });
  const [voice, setVoice] = useState<Loadable<EvaluationDetail>>(idle());
  const [queue, setQueue] = useState<Loadable<QualityReviewQueue>>(idle());
  const [cards, setCards] = useState<ReviewQueueItem[]>([]);
  const [calibration, setCalibration] = useState<CalibrationSummary | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [qa, setQaState] = useState(QA_DEFAULT);
  const [recalculating, setRecalculating] = useState(false);
  const [busyReview, setBusyReview] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState<string | null>(null);

  const qaRef = useRef<number | undefined>(undefined); // undefined until the judge changes it: the API default applies
  const seq = useRef({ spend: 0 });
  const debounce = useRef<ReturnType<typeof setTimeout>>();
  const events = useRef<ReturnType<typeof setTimeout>>();
  const wanted = useRef({ voice: false, queue: false });

  const loadSpend = useCallback(async () => {
    const n = ++seq.current.spend;
    const r = await getSpend(qaRef.current);
    if (n !== seq.current.spend) return;
    setSpend((p) => settle(r, p));
    if (r.ok && qaRef.current === undefined && "qaCostPerPersonRm" in r.data) setQaState(r.data.qaCostPerPersonRm);
    setRecalculating(false);
  }, []);
  const loadRouting = useCallback(async () => { const r = await getRouting(); setRouting((p) => settle(r, p)); }, []);
  const loadCoverage = useCallback(async () => { const r = await getCoverage(); setCoverage((p) => settle(r, p)); }, []);
  const loadImprovements = useCallback(async () => { const r = await getImprovements(); setImprovements((p) => settle(r, p)); }, []);
  const loadArticulator = useCallback(async () => { const r = await getArticulatorQuality(); setArticulator((p) => settle(r, p)); }, []);
  const loadVoice = useCallback(async () => { const r = await getEvaluation(VOICE_EVALUATION_ID); setVoice((p) => settle(r, p)); }, []);
  const loadQueue = useCallback(async () => {
    const r = await listReviews("pending");
    setQueue((p) => settle(r, p));
    if (r.ok) {
      setCards((c) => mergeQueue(c, r.data.reviews));
      setCalibration(r.data.calibration);
      setPendingCount(r.data.pendingCount);
    }
  }, []);

  // On opening the screen: coverage, spend, routing and improvements in parallel.
  useEffect(() => {
    void Promise.all([loadCoverage(), loadSpend(), loadRouting(), loadImprovements(), loadArticulator()]);
    return () => { clearTimeout(debounce.current); clearTimeout(events.current); };
  }, [loadCoverage, loadSpend, loadRouting, loadImprovements, loadArticulator]);

  // The voice and review data load when their tabs open.
  useEffect(() => {
    if (tab === "voice" && !wanted.current.voice) { wanted.current.voice = true; void loadVoice(); }
    if (tab === "cal" && !wanted.current.queue) { wanted.current.queue = true; void loadQueue(); }
  }, [tab, loadVoice, loadQueue]);

  /** Debounced: the figures are recalculated by the API, never here. */
  const setQa = useCallback((value: number) => {
    setQaState(value);
    clearTimeout(debounce.current);
    if (!inQaRange(value)) return;
    setRecalculating(true);
    debounce.current = setTimeout(() => { qaRef.current = value; void loadSpend(); }, 300);
  }, [loadSpend]);

  const review = useCallback(async (item: ReviewQueueItem, outcome: "upheld" | "overridden") => {
    setBusyReview(item.id);
    setReviewNote(null);
    const r = await submitReview(item.id, outcome === "upheld" ? { outcome } : { outcome, reason: item.suggestedOverride.reason });
    if (r.ok) {
      setCards((c) => c.map((x) => (x.id === item.id ? r.data.item : x)));
      setCalibration(r.data.calibration);
      setPendingCount(r.data.pendingCount);
    } else {
      setReviewNote(r.unavailable ? "Reviews are not available yet." : r.error);
      if (r.status === 409) void loadQueue();
    }
    setBusyReview(null);
  }, [loadQueue]);

  const onEvent = useCallback((e: Event) => {
    const spendEvent = e.type === "evaluation.created";
    const reviewEvent = e.type === "review.completed";
    if (!spendEvent && !reviewEvent) return;
    clearTimeout(events.current);
    events.current = setTimeout(() => {
      if (spendEvent || reviewEvent) { void loadSpend(); void loadRouting(); }
      if (reviewEvent) { void loadCoverage(); void loadImprovements(); if (wanted.current.queue) void loadQueue(); }
    }, 200);
  }, [loadSpend, loadRouting, loadCoverage, loadImprovements, loadQueue]);

  return { articulator, coverage, spend, routing, improvements, voice, queue, cards, calibration, pendingCount, qa, setQa, recalculating, review, busyReview, reviewNote, onEvent, reloadAll: () => { void loadArticulator(); void loadCoverage(); void loadSpend(); void loadRouting(); void loadImprovements(); if (wanted.current.voice) void loadVoice(); if (wanted.current.queue) void loadQueue(); } };
}
