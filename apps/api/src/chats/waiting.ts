import type { ChatTimingSettings, PacingSettings, PendingParty, PendingSource } from "@dairis/contracts";
import type { ChatState } from "../airis/state.js";
import { minuteMs } from "./timing.js";
import { KEPT_WARM_TAG_PREFIX } from "@dairis/scenarios";

/** The slice of a message row the waiting rules read. */
export interface WaitMessage {
  sender: "customer" | "agent" | "airis";
  tag: string | null;
  sentAt: string;
}

/** Airis tags its messages to the customer "Airis to Customer · ...". Anything else Airis writes is a note for the agent. */
const TO_CUSTOMER = /^Airis to Customer\b/;
/** Kept Warm messages (reminders.yaml keepWarm) go out while the customer waits for a free slot: the customer is still the one waiting. */
const isKeptWarm = (m: WaitMessage) => m.sender === "airis" && m.tag !== null && m.tag.startsWith(KEPT_WARM_TAG_PREFIX);

/**
 * Customer-facing: the customer's own messages, every agent message (a blocked draft is never stored, so every stored
 * agent message reached the customer), and Airis messages tagged "Airis to Customer". An Airis note or card shown only to
 * the agent (no such tag) never changes who is waited on, and nor does a Kept Warm message (the customer is still waiting on an agent).
 */
export const isCustomerFacing = (m: WaitMessage) => !isKeptWarm(m) && (m.sender !== "airis" || (m.tag !== null && TO_CUSTOMER.test(m.tag)));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const patterns = new Map<string, RegExp>();
/** Matches the tag of a reminder, built from reminders.yaml `tag` ("Airis to Customer · Reminder {number} of {of}, Sent for {agent}"). */
export function reminderTagPattern(tagTemplate: string): RegExp {
  let re = patterns.get(tagTemplate);
  if (!re) {
    const body = tagTemplate.split(/(\{number\}|\{of\}|\{agent\})/).map((part) => (part === "{number}" || part === "{of}" ? "\\d+" : part === "{agent}" ? ".+" : escape(part))).join("");
    re = new RegExp(`^${body}$`);
    patterns.set(tagTemplate, re);
  }
  return re;
}

/**
 * The customer's average reply time in whole seconds (rounded up, at least 1) over their last 3 replies, or null with none. A reply is a customer
 * message whose previous customer-facing message was from the agent or Airis to Customer; its time is the gap between the two.
 * A second customer message in a row is not a reply. Messages must be oldest first.
 */
export function customerReplySecOf(messages: WaitMessage[]): number | null {
  const facing = messages.filter(isCustomerFacing);
  const gaps: number[] = [];
  for (let i = 1; i < facing.length; i++) {
    if (facing[i].sender !== "customer" || facing[i - 1].sender === "customer") continue;
    gaps.push(Math.max(0, Date.parse(facing[i].sentAt) - Date.parse(facing[i - 1].sentAt)));
  }
  const last = gaps.slice(-3);
  // Rounded up, never 0: a reply always takes some time, so a very quick one reads 1 second.
  return last.length ? Math.max(1, Math.ceil(last.reduce((a, b) => a + b, 0) / last.length / 1000)) : null;
}

export interface Wait {
  /** agent and customer by the last-message rule or the switch; internal and external only by the switch (docs/behavioral-intelligence.md 5.4). */
  waitingOn: PendingParty | null;
  /** Agent wait: the customer's last message. Customer wait: the silence start (last customer-facing message that is not a reminder). Switched: the switch time. */
  waitingSince: string | null;
  lastCustomerAt: string | null;
  /** When the switch applies: its time. Otherwise null. */
  setAt: string | null;
  /** How waitingOn was decided: rule (last message), agent (set by hand) or airis (read from the agent's reply). Null when waitingOn is. */
  source: PendingSource | null;
  /** internal and external: who is being waited on. Otherwise null. */
  note: string | null;
}

/** waitSet.by when Airis read the pending party from the agent's reply (any other value is the agent who set it by hand). */
export const AIRIS_SETTER = "airis";

/** messages must be in order (oldest first). Only assigned chats that have not ended are waiting on someone. */
export function computeWait(chat: { agentId: string | null; section: string }, messages: WaitMessage[], reminderTag: RegExp, waitSet: ChatState["waitSet"] = null): Wait {
  const facing = messages.filter(isCustomerFacing);
  const lastCustomer = [...facing].reverse().find((m) => m.sender === "customer");
  const lastCustomerAt = lastCustomer?.sentAt ?? null;
  const last = facing.at(-1);
  if (!last || !chat.agentId || chat.section === "ended") return { waitingOn: null, waitingSince: null, lastCustomerAt, setAt: null, source: null, note: null };
  // The switch holds until a customer or agent message comes after it (Airis messages do not end it).
  if (waitSet && !facing.some((m) => m.sender !== "airis" && m.sentAt > waitSet.at)) {
    const dependency = waitSet.on === "internal" || waitSet.on === "external";
    return { waitingOn: waitSet.on, waitingSince: waitSet.at, lastCustomerAt, setAt: waitSet.at, source: waitSet.by === AIRIS_SETTER ? "airis" : "agent", note: dependency ? (waitSet.note ?? null) : null };
  }
  if (last.sender === "customer") return { waitingOn: "agent", waitingSince: last.sentAt, lastCustomerAt, setAt: null, source: "rule", note: null };
  // Reminders never restart the silence clock: measure from the last message that is not one.
  const silenceStart = [...facing].reverse().find((m) => !(m.sender === "airis" && m.tag !== null && reminderTag.test(m.tag))) ?? last;
  return { waitingOn: "customer", waitingSince: silenceStart.sentAt, lastCustomerAt, setAt: null, source: "rule", note: null };
}

/** ok below the alert time, overdue at agentWaitAlertMin, critical at twice that. Real minutes: demo speed does not apply to agent waits. */
export function waitLevelOf(since: string, now: Date, timing: Pick<ChatTimingSettings, "agentWaitAlertMin">): "ok" | "overdue" | "critical" {
  const waited = now.getTime() - Date.parse(since);
  const alert = timing.agentWaitAlertMin * 60_000;
  return waited >= alert * 2 ? "critical" : waited >= alert ? "overdue" : "ok";
}

/** The company-side parties the customer can be waiting on (everyone but the customer). */
export const isCompanySide = (party: PendingParty | null | undefined): party is "agent" | "internal" | "external" => party === "agent" || party === "internal" || party === "external";

/**
 * The wait level: on the agent counted with agentWaitAlertMin; on an internal or external dependency counted with the pacing setting
 * dependencyAlertMin (docs/behavioral-intelligence.md 5.4); otherwise null (waiting on the customer, ended or unassigned).
 */
export function waitLevelFor(wait: Pick<Wait, "waitingOn" | "waitingSince">, now: Date, timing: Pick<ChatTimingSettings, "agentWaitAlertMin">, pacing: Pick<PacingSettings, "dependencyAlertMin">): "ok" | "overdue" | "critical" | null {
  if (!wait.waitingSince || !isCompanySide(wait.waitingOn)) return null;
  return waitLevelOf(wait.waitingSince, now, { agentWaitAlertMin: wait.waitingOn === "agent" ? timing.agentWaitAlertMin : pacing.dependencyAlertMin });
}

export interface ReminderPlan {
  /** Reminders sent for the current silence (0 once the customer or agent has written since). */
  sent: number;
  of: number;
  /** When the next reminder is due; null once all are sent. */
  nextAt: string | null;
  /** When Airis closes the chat; null until the final reminder is sent (with no reminders, the first-reminder time). */
  closesAt: string | null;
  /** Length of one setting minute for this chat, in ms. */
  minuteMs: number;
}

/**
 * The reminder schedule for a chat waiting on the customer since `since`.
 * Reminder N is due at silence + firstReminderAfterMin + (N - 1) x betweenRemindersMin. With reminderCount 0 the chat closes
 * at the first-reminder time. Quiet chats run at demo speed when it is on.
 */
export function reminderPlan(timing: ChatTimingSettings, quiet: boolean, since: string, state: ChatState["reminders"]): ReminderPlan {
  const unit = minuteMs(timing, quiet);
  const start = Date.parse(since);
  const of = timing.reminderCount;
  const sent = state && state.since === since ? Math.min(state.sent, of) : 0;
  const dueAt = (n: number) => new Date(start + (timing.firstReminderAfterMin + (n - 1) * timing.betweenRemindersMin) * unit).toISOString();
  let closesAt: string | null = null;
  if (of === 0) closesAt = new Date(start + timing.firstReminderAfterMin * unit).toISOString();
  else if (sent >= of) closesAt = state?.closesAt ?? new Date(Date.parse(dueAt(of)) + timing.closeAfterFinalMin * unit).toISOString();
  return { sent, of, nextAt: sent < of ? dueAt(sent + 1) : null, closesAt, minuteMs: unit };
}

/** reminders.yaml "{closeIn}": "2 minutes", "1 minute", "90 seconds", "20 seconds". */
export function formatCloseIn(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec >= 60 && sec % 60 === 0) {
    const m = sec / 60;
    return `${m} minute${m === 1 ? "" : "s"}`;
  }
  return `${sec} second${sec === 1 ? "" : "s"}`;
}
