import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { DemoChatView, type DemoTranscriptLine } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { getChatDetail } from "../chats/views.js";
import { buildSnapshot, interactionOf } from "../activity/snapshot.js";
import { scenarioOf } from "../airis/panel.js";
import { nameOf } from "../gold/people.js";
import { channelRules } from "../chats/channels.js";

/**
 * GET /v1/demo/chats/{id}: one Simulator chat as the Demo Control Center shows it. The customer view holds only what the customer saw
 * (customer-facing messages); an identity-check answer is shown as its label, never its value. The state comes from the same functions as
 * the Workbench and Agent Monitoring (chat detail and the activity snapshot), so nothing is worked out twice. 404 for an unknown or Live chat.
 */
export function demoChatView(ctx: AppContext, chatId: string, now: Date = new Date()): DemoChatView {
  const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!chat || chat.world !== "telco") throw new HttpError(404, `Chat ${chatId} not found`);
  const detail = getChatDetail(ctx, chatId, now);
  if (!detail) throw new HttpError(404, `Chat ${chatId} not found`);
  const snap = buildSnapshot(ctx, "telco", now);
  const v = interactionOf(snap, snap.chatById.get(chatId)!);
  const agentName = chat.agentId ? nameOf(ctx, chat.agentId) : "";
  const open = detail.section !== "ended" && !!chat.agentId;
  const struggle = detail.struggle;

  const transcript: DemoTranscriptLine[] = detail.messages
    .filter((m) => m.customerFacing)
    .map((m) => ({
      id: m.id,
      side: m.sender === "customer" ? "customer" : "company",
      author: m.sender === "customer" ? "Customer" : m.sender === "airis" ? "Airis" : agentName || "Agent",
      text: m.verificationCheck ? `Identity check answer: ${m.verificationCheck}` : m.text,
      sentAt: m.sentAt,
    }));

  return DemoChatView.parse({
    state: {
      chatId,
      customerName: detail.customerName,
      channel: chat.channel,
      section: chat.section,
      sectionLabel: ctx.scenarios.demo.sectionLabels[chat.section],
      agentName: agentName || null,
      pendingParty: v.interaction.pendingParty,
      pendingSource: open ? detail.waitingSource : null,
      pendingSince: open ? detail.waitingSince : null,
      pendingNote: open ? detail.waitingNote : null,
      sendPausedUntil: detail.sendPausedUntil,
      burstCount: detail.burst?.count ?? 0,
      burstSettlesAt: detail.burst?.settlesAt ?? null,
      struggleLevel: struggle?.level ?? null,
      struggleSince: struggle?.since ?? null,
      struggleCause: struggle?.likelyCauseLabel ?? null,
      struggleCauseCode: struggle?.likelyCause ?? null,
      assist: detail.assist ?? null,
      focus: v.interaction.focusedNow.map((f) => ({ personName: f.personName, since: f.since })),
      customerQuiet: detail.customerQuiet,
    },
    transcript,
    effort: { ...v.interaction, timeline: v.sessions, waits: v.waits },
    emailSubject: channelRules(chat.channel).subjectLine ? (scenarioOf(ctx, chat)?.email?.subject ?? null) : null,
  });
}
