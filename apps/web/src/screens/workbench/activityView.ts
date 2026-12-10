/** Display helpers for the Agent Activity parts of the Workbench. The API decides the burst, the pause and who waits longest; these only format. */
import type { CustomerBurst, SendPauseNext } from "@dairis/contracts";

/** Whole seconds from one ISO time to another, never below 0. */
export function secondsBetween(fromIso: string, toMs: number): number {
  const from = Date.parse(fromIso);
  if (Number.isNaN(from)) return 0;
  return Math.max(0, Math.floor((toMs - from) / 1000));
}

/** 80 reads "1:20"; an hour or more reads "1:05:20". */
export function elapsedLabel(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The short inbox note for a customer burst: "4 messages in 20 s". At least 1 s, as the API's burst text counts it. */
export function burstNote(burst: Pick<CustomerBurst, "count" | "firstAt" | "lastAt">): string {
  const span = Math.max(1, Math.round((Date.parse(burst.lastAt) - Date.parse(burst.firstAt)) / 1000));
  return `${burst.count} messages in ${Number.isFinite(span) ? span : 1} s`;
}

/**
 * The send pause line once a reply is out (docs/agent-activity.md section 6):
 * "Mei Ling has waited 1:20. Send unlocks in 0:24, or as soon as the customer replies."
 * Without a next customer it keeps the original line. The name is returned apart so the screen can make it a button.
 */
export function pauseLine(next: SendPauseNext | null, pauseSeconds: number, nowMs: number): { name: string | null; waited: string | null; text: string } {
  const unlock = `Send unlocks in ${elapsedLabel(pauseSeconds)}, or as soon as the customer replies.`;
  if (!next) return { name: null, waited: null, text: `Focus on your other chats. ${unlock}` };
  const waited = elapsedLabel(secondsBetween(next.waitingSince, nowMs));
  return { name: next.customerName, waited, text: ` has waited ${waited}. ${unlock}` };
}
