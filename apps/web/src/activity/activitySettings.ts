import { useSyncExternalStore } from "react";
import type { ActivitySettings } from "@dairis/contracts";
import { getActivitySettings } from "../api/client";

/**
 * The administrator's Agent Activity settings (GET /v1/settings/activity), shared by the collector, the Airis column and Settings.
 * The Settings card writes the saved answer back here, so every open screen in the tab sees the change at once.
 */
export type ActivitySettingsSnapshot = { state: "idle" | "loading" | "ready" | "unavailable" | "error"; data: ActivitySettings | null; error?: string };

let snap: ActivitySettingsSnapshot = { state: "idle", data: null };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const getActivitySettingsSnapshot = () => snap;
export function subscribeActivitySettings(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Stores what the API answered (after a PUT, or a GET elsewhere). */
export function setActivitySettingsSnapshot(data: ActivitySettings) {
  snap = { state: "ready", data };
  emit();
}

/** Asks the API again. One request at a time; a failed refresh keeps the last answer. */
export function refreshActivitySettings(): Promise<void> {
  if (inFlight) return inFlight;
  if (snap.state === "idle") { snap = { state: "loading", data: null }; emit(); }
  inFlight = getActivitySettings().then((r) => {
    if (r.ok) snap = { state: "ready", data: r.data };
    else if (r.unavailable) snap = { state: "unavailable", data: null };
    else snap = { state: snap.data ? "ready" : "error", data: snap.data, error: r.error };
    emit();
  }).finally(() => { inFlight = null; });
  return inFlight;
}

/**
 * What the collector may do: true sends, false sends nothing, null holds signals until the setting is known.
 * Only an answer from the API turns sending on.
 */
export const trackingFrom = (s: ActivitySettingsSnapshot): boolean | null => (s.data ? s.data.trackingEnabled : null);

export function useActivitySettings(): ActivitySettingsSnapshot {
  return useSyncExternalStore(subscribeActivitySettings, getActivitySettingsSnapshot, getActivitySettingsSnapshot);
}

/** Test seam: back to the state before any request. */
export function resetActivitySettingsForTest() {
  snap = { state: "idle", data: null };
  inFlight = null;
}
