import { InteractionChannel, type CustomerBurst } from "@dairis/contracts";
import { burstText, type ChannelsFile } from "@dairis/scenarios";

/**
 * Channel rules (docs/agent-activity.md section 6). The one place that decides what a channel does; nothing else in the API checks
 * a channel name. Email is asynchronous: it never takes a chat slot, and none of the live-conversation pacing applies to it.
 */
export interface ChannelRules {
  /** Counts against the agent's chat slots, so it queues when they are full. Email is assigned to an available agent without a slot. */
  takesSlot: boolean;
  /** Airis sends the "Are you still there?" Pulse Check greeting on assignment. Email has no Pulse Check: it opens in Active Chats. */
  pulseCheck: boolean;
  /** Send switches off for sendPauseSec after a delivered reply (docs/send-pause.md). */
  sendPause: boolean;
  /** Reply hold and merge (docs/reply-consolidation.md), with its context analysis and draft advisories. */
  holdAndMerge: boolean;
  /** Customer burst detection (section 6): ChatSummary.burst. */
  burst: boolean;
  /** Per-message charges: the WhatsApp Cost service-message and intervention rows. */
  messagingCost: boolean;
  /** "Are you still there?" reminders and the No Response auto-close (docs/inbox-reminders-moods.md section 3). */
  remindersAndAutoClose: boolean;
  /** Messages carry a subject line (an email thread). The Demo Control Center's customer view shows the scenario's subject. */
  subjectLine: boolean;
}

const RULES: Record<InteractionChannel, ChannelRules> = {
  whatsapp: { takesSlot: true, pulseCheck: true, sendPause: true, holdAndMerge: true, burst: true, messagingCost: true, remindersAndAutoClose: true, subjectLine: false },
  live_chat: { takesSlot: true, pulseCheck: true, sendPause: true, holdAndMerge: true, burst: true, messagingCost: false, remindersAndAutoClose: true, subjectLine: false },
  email: { takesSlot: false, pulseCheck: false, sendPause: false, holdAndMerge: false, burst: false, messagingCost: false, remindersAndAutoClose: false, subjectLine: true },
};

export const channelRules = (channel: InteractionChannel): ChannelRules => RULES[channel];

/**
 * The send pause for a chat on this channel: the setting where the channel has one, else 0 (no pause). Live Chat uses the pacing
 * setting liveChatPauseSec when it is set (docs/behavioral-intelligence.md 5.3); WhatsApp always uses chat timing's sendPauseSec.
 */
export const sendPauseSecFor = (channel: InteractionChannel, sendPauseSec: number, liveChatPauseSec: number | null = null) =>
  !RULES[channel].sendPause ? 0 : channel === "live_chat" && liveChatPauseSec !== null ? liveChatPauseSec : sendPauseSec;

/** The same rule under the name the cooldown effectiveness figures use (activity/pacing.ts). */
export const cooldownSecFor = sendPauseSecFor;

/** The channels whose chats take a slot: what slot counting filters on. */
export const SLOT_CHANNELS: InteractionChannel[] = InteractionChannel.options.filter((c) => RULES[c].takesSlot);

/** Who sent a message, and the tag the waiting rules read. */
interface BurstMessage {
  sender: "customer" | "agent" | "airis";
  text: string;
  tag: string | null;
  sentAt: string;
}

/** Airis tags its messages to the customer "Airis to Customer · ..." (Kept Warm included). Anything else Airis writes is a note for the agent. */
const TO_CUSTOMER = /^Airis to Customer\b/;
/** Identity-check answers are separate messages by design, never a burst. */
const IDENTITY_ANSWER = /^\[answer:[^\]]*\]$/i;
const isCompanyMessage = (m: BurstMessage) => m.sender === "agent" || (m.sender === "airis" && m.tag !== null && TO_CUSTOMER.test(m.tag));

/**
 * Customer burst (docs/agent-activity.md section 6): minMessages or more customer messages within windowSec, with no company message
 * (agent, or Airis to the customer) after the first of them. Held until the agent or Airis replies. Of the customer's messages since
 * the last company message, the window with the most messages wins (the latest on a tie). Identity answers are not counted.
 * Null for a channel without burst detection and for an ended chat. `messages` are oldest first.
 */
export function customerBurst(chat: { channel: InteractionChannel; section: string }, messages: BurstMessage[], file: Pick<ChannelsFile, "burst">, settle?: { settleSec: number; now: Date }): CustomerBurst | null {
  if (!channelRules(chat.channel).burst || chat.section === "ended") return null;
  let lastCompany = messages.length - 1;
  while (lastCompany >= 0 && !isCompanyMessage(messages[lastCompany])) lastCompany--;
  const times = messages
    .slice(lastCompany + 1)
    .filter((m) => m.sender === "customer" && !IDENTITY_ANSWER.test(m.text.trim()))
    .map((m) => ({ at: m.sentAt, ms: Date.parse(m.sentAt) }));
  const windowMs = file.burst.windowSec * 1000;
  let best: { from: number; to: number } | null = null;
  for (let to = 0, from = 0; to < times.length; to++) {
    while (times[to].ms - times[from].ms > windowMs) from++;
    if (!best || to - from >= best.to - best.from) best = { from, to };
  }
  if (!best) return null;
  const count = best.to - best.from + 1;
  if (count < file.burst.minMessages) return null;
  const seconds = Math.max(1, Math.round((times[best.to].ms - times[best.from].ms) / 1000));
  // Burst guard (docs/behavioral-intelligence.md 5.5): still settling until the customer's last message plus burstSettleSec; null once passed.
  const settlesMs = settle ? times[times.length - 1].ms + settle.settleSec * 1000 : 0;
  const settlesAt = settle && settlesMs > settle.now.getTime() ? new Date(settlesMs).toISOString() : null;
  return { count, firstAt: times[best.from].at, lastAt: times[best.to].at, text: burstText(file, count, seconds), settlesAt };
}
