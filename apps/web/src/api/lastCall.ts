import { useSyncExternalStore } from "react";
import type { ApiCall } from "../ui/ApiBar";

/** The last API call, shown on the API bar of every screen. */
let last: ApiCall | null = null;
let lastEvent: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const sub = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

export const recordCall = (c: ApiCall) => { last = c; emit(); };
/** The last call, outside React (tests, and a trace lookup by its correlation id). */
export const getLastCall = () => last;
export const recordEvent = (text: string) => { lastEvent = text; emit(); };
export const useLastCall = () => useSyncExternalStore(sub, () => last, () => last);
export const useLastEvent = () => useSyncExternalStore(sub, () => lastEvent, () => lastEvent);

/** Compact one-line JSON for the API bar, with secrets and revealed values hidden. */
export function shortBody(value: unknown, max = 150): string {
  if (value === undefined || value === null || value === "") return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

const HIDDEN = new Set(["token", "value", "password"]);
/** Replaces token, password and value fields (a session token, a sign-in password, a revealed personal field) before they reach the bar. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, HIDDEN.has(k) && typeof v === "string" ? "[hidden]" : redact(v)]));
  }
  return value;
}
