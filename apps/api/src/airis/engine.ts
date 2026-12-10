import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { articlesForChat } from "../live/enrich.js";
import { schema } from "@dairis/db";
import { AccountSearchResponse, BurstSettlingError, CheckDraftResponse, OpenCaseResponse, OptimizationAdvice, Emotion, PauseOverrideReason, RevealResponse, SendMessageResponse, SetWaitingResponse, type AdviceChoice, type AirisPanel, type ArticulateRequest, type CloseChat, type DraftAdvisories, type ResponseValidation, type RevealField } from "@dairis/contracts";
import type { ChatScenario } from "@dairis/scenarios";
import { AbuseOut, CaseCheckOut, ContextAnalysisOut, EmotionOut, HandoverOut, SuggestOut } from "../ai/types.js";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { checkMessage, recentTranscript } from "./check.js";
import { applyCaseAction, caseCheckOf, ticketStatusOf } from "./cases.js";
import { closeChat } from "./close.js";
import { postMessage } from "./messages.js";
import { buildPanel, scenarioOf } from "./panel.js";
import { isLiveScenarioId } from "../live/world.js";
import { airisOf, DEFAULTS, parseTicketDraft, expectedReplies, findTaggedStep, hasBlock, isPolicyStep, nextAgentMessageStep } from "./scripts.js";
import { patchArticulator, patchState, recordMood, stateOf, type ChatState } from "./state.js";
import { validateResponse } from "./validation.js";
import { articulateDraft, articulatorCheck, keepDraft, matchArticulated, offeredFor, recordFeedback } from "../articulator/service.js";
import { draftHash } from "../articulator/rules.js";
import { findAll, isPulseCheckStep } from "@dairis/scenarios";
import { classify, playbookKey, playbookRun } from "../gold/brief.js";
import { chatInput, chatMeta, consolidationOn, customerMessageCount } from "../replies/context.js";
import { LIVE_INTERVENTION_PREFIX, logIntervention, loggedChannel } from "../replies/history.js";
import { adviseDraft } from "../replies/optimize.js";
import { detectException, holdDue, judge, mergeParts, missingQuestions, topicChanged, type HoldPart } from "../replies/rules.js";
import { readReplySettings } from "../replies/settings.js";
import { redact } from "../audit/index.js";
import { readChatTiming } from "../chats/timing.js";
import { sendPausedUntil, sendPausedMessage } from "../chats/sendPause.js";
import { channelRules, customerBurst, sendPauseSecFor } from "../chats/channels.js";
import { readPacingSettings } from "../chats/pacingSettings.js";
import { ADVISE_MIN_LENGTH, nextStepDetails, nextStepDue, nextStepFlagFor, nextStepEnabled, nextStepMissing, stepNextStep } from "./nextStep.js";
import { messagesOf } from "../chats/views.js";
import { computeWait, reminderTagPattern, waitLevelFor } from "../chats/waiting.js";
import { dependencyNote, onAgentMessageDelivered } from "../chats/pendingParty.js";
import { fillAccount, inquiryRows, inquiryViews, needsAuthorisation, relationOf, searchAccounts, RefStore, viewOf, waitingInquiry, MAX_ADDED, accountsOf } from "./inquiries.js";

type ChatRow = typeof schema.chats.$inferSelect;
type Reason = z.infer<typeof CloseChat>["reason"];
type Field = z.infer<typeof RevealField>["field"];
type ActionType = "pulse_check" | "verify_identity" | "request_authorisation";
/** POST /v1/chats/:id/messages (SendMessage). Tests pass only the fields they need. */
type SendBody = {
  text: string;
  useRewrite?: boolean;
  sendAnyway?: boolean;
  skipNextStep?: boolean;
  articulated?: { style: string };
  pauseOverride?: { reason: PauseOverrideReason; note?: string };
  ignoreBurst?: boolean;
  acknowledgeWarnings?: boolean;
  advice?: AdviceChoice;
};

const TOKEN_ANSWER = /^\[answer:[^\]]*\]$/i;
const REVEAL_TTL_MS = 3000;
const AIRIS = "airis";

/**
 * The step engine. It owns every Airis behaviour on a chat: Pulse Check, identity checks, message checks,
 * the abuse policy, emotion and case check, close. chats.step is the last scripted step that has run.
 * Customer replies are never faked: the simulator posts them through the webhook, and the engine counts them.
 * All work on one chat is serialised through lock(), so a webhook, a timer and an agent click cannot interleave.
 */
export class Engine {
  private tails = new Map<string, Promise<unknown>>();
  private pending = new Set<Promise<void>>();
  private timers = new Set<NodeJS.Timeout>();
  private scheduled = new Set<string>();
  private revealed = new Map<string, { field: Field; until: number }>();
  /** References handed out by account searches (docs/multi-inquiry.md section 3). */
  private refs = new RefStore();
  private stopped = false;

  constructor(private ctx: AppContext) {
    // Any assignment (webhook, status change, a slot freed by close) starts Airis on that chat.
    ctx.bus.subscribe((e) => {
      if (e.type === "chat.assigned") this.spawn(e.chatId, () => this.onAssigned(e.chatId));
    });
  }

  // ---------- plumbing ----------

  private delay() {
    const n = Number(this.ctx.env.AIRIS_AUTO_DELAY_MS ?? 800);
    return Number.isFinite(n) && n >= 0 ? n : 800;
  }

  private lock<T>(chatId: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.tails.get(chatId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.tails.set(chatId, tail);
    void tail.then(() => {
      if (this.tails.get(chatId) === tail) this.tails.delete(chatId);
    });
    return run;
  }

  /** Runs fn on the chat after ms, under its lock. Tracked so tests can await settled(). */
  private later(chatId: string, ms: number, fn: () => Promise<void> | void) {
    if (this.stopped) return;
    const p = new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        this.lock(chatId, fn)
          .catch((err) => console.error(`[airis] ${chatId}: ${(err as Error).message}`))
          .finally(resolve);
      }, ms);
      this.timers.add(t);
      t.unref();
    });
    this.pending.add(p);
    void p.then(() => this.pending.delete(p));
  }

  /** Runs fn on the chat under its lock, so a reminder or auto-close cannot interleave with a webhook, an agent click or a close. */
  exclusive<T>(chatId: string, fn: () => Promise<T> | T): Promise<T> {
    return this.lock(chatId, fn);
  }

  /** Runs fn on the chat at once (behind any work already queued for it). Tracked like later(). */
  private spawn(chatId: string, fn: () => Promise<void> | void) {
    if (this.stopped) return;
    const p = this.lock(chatId, fn)
      .catch((err) => console.error(`[airis] ${chatId}: ${(err as Error).message}`))
      .then(() => undefined);
    this.pending.add(p);
    void p.then(() => this.pending.delete(p));
  }

  /** Resolves when no scheduled Airis action is waiting. For tests. */
  async settled() {
    while (this.pending.size) await Promise.all([...this.pending]);
    await Promise.all([...this.tails.values()]);
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private chat(id: string): ChatRow | undefined {
    return this.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get();
  }
  private mustChat(id: string): ChatRow {
    const c = this.chat(id);
    if (!c) throw new HttpError(404, `Chat ${id} not found`);
    return c;
  }
  private live(id: string): ChatRow {
    const c = this.mustChat(id);
    if (!c.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (c.section === "ended") throw new HttpError(409, "This chat has ended");
    return c;
  }
  private audit(actor: string, action: string, target: string, payload: Record<string, unknown>) {
    return writeAudit(this.ctx.db, { actor, action, target, payload });
  }

  /** Sets the step, resets the per-step counters and clears the cached suggestion and block. */
  private enterStep(chatId: string, idx: number) {
    this.ctx.db.update(schema.chats).set({ step: idx }).where(eq(schema.chats.id, chatId)).run();
    patchState(this.ctx.db, chatId, { replies: 0, suggestion: null, lastBlock: null });
  }

  // ---------- assignment ----------

  /** Pulse Check ("Are you still there?") applies to Simulator chats on a channel that has one (not Live, not Email). */
  private hasPulseCheck(chat: ChatRow, sc: ChatScenario) {
    return sc.world !== "ewallet" && channelRules(chat.channel).pulseCheck;
  }

  /** Step 0 runs when the chat is assigned: handover summary, case check and first emotion through the provider. */
  private async onAssigned(chatId: string) {
    const chat = this.chat(chatId);
    const sc = chat && scenarioOf(this.ctx, chat);
    if (!chat || !sc || !chat.agentId || chat.section === "ended") return;
    const input = { scenarioId: sc.id, step: 0 };
    const meta = { chatId };
    const [handover, caseCheck, emo] = await Promise.all([
      this.ctx.ai.run("handover_summary", input, HandoverOut, meta),
      this.ctx.ai.run("case_check", input, CaseCheckOut, meta),
      this.ctx.ai.run("emotion", input, EmotionOut, meta),
    ]);
    patchState(this.ctx.db, chatId, { handover: handover.output, caseCheck: caseCheck.output });
    const pulse = this.hasPulseCheck(chat, sc);
    this.ctx.db.update(schema.chats).set({ emotion: emo.output.emotion, section: pulse ? "pulse" : "active" }).where(eq(schema.chats.id, chatId)).run();
    recordMood(this.ctx.db, chatId, emo.output.emotion);
    const { action, linkedTicket, reasons, confidence } = caseCheck.output;
    this.ctx.bus.publish({ type: "airis.updated", chatId, emotion: emo.output.emotion, caseCheck: { action, ...(linkedTicket ? { linkedTicket } : {}), reasons, confidence } });
    this.audit(AIRIS, "airis.step_run", chatId, { step: 0, trigger: "chat_assigned", agentId: chat.agentId });
    // A queued chat already holds the customer's first message: step 0 is complete, so Pulse Check can go out.
    // Live and Email have no Pulse Check: a queued chat gets its emotion, suggestion and Active section now (a chat that was assigned on arrival already has them).
    if (!pulse) {
      const now = stateOf(this.chat(chatId)!);
      if (now.replies >= expectedReplies(sc, 0) && now.suggestion === null) await this.settle(chatId);
    } else if (stateOf(this.chat(chatId)!).replies >= expectedReplies(sc, 0)) this.scheduleAuto(chatId);
  }

  // ---------- auto steps (Pulse Check) ----------

  /** If the current step is complete and the next one is automatic, run it after the short pause. */
  private scheduleAuto(chatId: string) {
    const chat = this.chat(chatId);
    const sc = chat && scenarioOf(this.ctx, chat);
    if (!chat || !sc || !chat.agentId || chat.section === "ended") return;
    const idx = chat.step + 1;
    const next = sc.steps[idx];
    if (!next || next.trigger !== "airis_auto" || isPolicyStep(next)) return;
    if (stateOf(chat).replies < expectedReplies(sc, chat.step)) return;
    const key = `${chatId}:${idx}`;
    if (this.scheduled.has(key)) return;
    this.scheduled.add(key);
    this.later(chatId, this.delay(), () => this.runAuto(chatId, idx));
  }

  private async runAuto(chatId: string, idx: number) {
    this.scheduled.delete(`${chatId}:${idx}`);
    const chat = this.chat(chatId);
    const sc = chat && scenarioOf(this.ctx, chat);
    if (!chat || !sc || chat.section === "ended" || chat.step !== idx - 1) return;
    if (stateOf(chat).replies < expectedReplies(sc, chat.step)) return;
    await this.runStep(chat, sc, idx, "airis_auto");
  }

  /** Runs one scripted step: moves chats.step, posts the step's Airis messages, and settles it if no reply is expected. */
  private async runStep(chat: ChatRow, sc: ChatScenario, idx: number, trigger: string) {
    const step = sc.steps[idx];
    this.enterStep(chat.id, idx);
    // A Demo Control Center set can put a scripted chat on Email, which has no Pulse Check: the greeting step is passed over unsent,
    // as complete (the customer owes no "Yes, still here."), so its suggestion is ready for the agent's first reply.
    if (isPulseCheckStep(sc, idx) && !channelRules(chat.channel).pulseCheck) {
      patchState(this.ctx.db, chat.id, { replies: expectedReplies(sc, idx) });
      this.audit(AIRIS, "airis.step_run", chat.id, { step: idx, trigger, skipped: "no_pulse_check", channel: chat.channel });
      await this.settle(chat.id);
      return;
    }
    for (const m of step.messages ?? []) if (m.from === "airis") postMessage(this.ctx, chat.id, "airis", m.text, m.tag ?? null);
    if (idx === 1 && (step.messages ?? []).some((m) => /Pulse Check/i.test(m.tag ?? ""))) this.ctx.bus.publish({ type: "airis.pulse_sent", chatId: chat.id });
    this.audit(AIRIS, "airis.step_run", chat.id, { step: idx, trigger });
    if (expectedReplies(sc, idx) === 0) await this.settle(chat.id);
  }

  /** The current step has all its customer replies: update emotion, section and suggestion, then look for the next auto step. */
  private async settle(chatId: string) {
    const chat = this.chat(chatId);
    const sc = chat && scenarioOf(this.ctx, chat);
    if (!chat || !sc || !chat.agentId || chat.section === "ended") return;
    const cm = chatMeta(this.ctx, chat);
    const input = { scenarioId: sc.id, step: chat.step };
    const emo = await this.ctx.ai.run("emotion", chatInput(this.ctx, chat, input), EmotionOut, cm);
    const step = sc.steps[chat.step];
    let suggestion: string | null = null;
    if (typeof airisOf(step).sug === "string") {
      suggestion = (await this.ctx.ai.run("suggest_reply", chatInput(this.ctx, chat, input), SuggestOut, cm)).output.reply.trim() || null;
      // A model call that failed, timed out or gave nothing usable returns an empty reply: offer the approved one instead of no card.
      if (!suggestion) {
        suggestion = (sc.world === "ewallet" ? articlesForChat(this.ctx, chat, 1)[0]?.agentAnswer : String(airisOf(step).sug || step.agentDraft || ""))?.trim() || null;
        this.audit(AIRIS, "airis.suggestion_fallback", chatId, { step: chat.step, world: sc.world ?? "telco", source: suggestion ? (sc.world === "ewallet" ? "article" : "script") : "none" });
      }
    }
    // Live (ewallet) and Email chats have no Pulse Check greeting: the customer has already written, so the chat is Active.
    const section = this.hasPulseCheck(chat, sc) && (chat.step === 0 || (chat.step === 1 && stateOf(this.chat(chatId)!).replies < expectedReplies(sc, 1))) ? "pulse" : "active";
    this.ctx.db.update(schema.chats).set({ emotion: emo.output.emotion, section }).where(eq(schema.chats.id, chatId)).run();
    recordMood(this.ctx.db, chatId, emo.output.emotion);
    patchState(this.ctx.db, chatId, { suggestion });
    this.ctx.bus.publish({ type: "airis.updated", chatId, emotion: emo.output.emotion });
    this.scheduleAuto(chatId);
  }

  // ---------- customer messages (from the webhook) ----------

  /** Called by the webhook after it stores a customer message and tries to assign the chat. */
  onCustomerMessage(chatId: string, text: string, messageId?: string): Promise<void> {
    return this.lock(chatId, () => this.customerMessage(chatId, text, messageId));
  }

  private async customerMessage(chatId: string, text: string, messageId?: string) {
    const chat = this.chat(chatId);
    const sc = chat && scenarioOf(this.ctx, chat);
    if (!chat || !sc || chat.section === "ended") return;
    // A customer reply also ends the silence: the reminder count starts again from 0.
    let state = patchState(this.ctx.db, chatId, { replies: stateOf(chat).replies + 1, reminders: null });

    // LM1/LM2: one context analysis per customer message, when it arrives (reply consolidation on for the queue only).
    await this.analyse(chat, text);

    // A queued chat only keeps the customer warm; Airis starts when it is assigned.
    if (!chat.agentId) return;

    // Articulator AI: the customer has spoken, so a pending confusion is over; the verdict on the last agent message follows (rules only, no model call).
    if (state.articulator.pendingConfusion) state = patchArticulator(this.ctx.db, chatId, () => ({ pendingConfusion: null }));
    if (recordFeedback(this.ctx, this.mustChat(chatId), messageId, text)) this.ctx.bus.publish({ type: "airis.updated", chatId });

    // Identity answers are tokens only: count them, never store or log what they stand for.
    // They count toward the most recently requested inquiry that is not verified yet (inquiry 1 as before when it is the one waiting).
    const target = waitingInquiry(this.ctx, chat, state);
    const isToken = target !== null && TOKEN_ANSWER.test(text.trim());
    if (isToken && target === 1) {
      state = patchState(this.ctx.db, chatId, { verifyPassed: Math.min(3, state.verifyPassed + 1) });
      if (messageId && inquiryRows(this.ctx, chatId).length) this.tagMessage(messageId, 1);
      if (state.verifyPassed >= 3) {
        this.ctx.db.update(schema.chats).set({ verified: true }).where(eq(schema.chats.id, chatId)).run();
        this.ctx.bus.publish({ type: "airis.verified", chatId, passed: 3, of: 3 });
        this.audit(AIRIS, "airis.verified", chatId, { passed: 3, of: 3, method: "airis", values: "tokens only" });
      }
    } else if (isToken) {
      if (messageId) this.tagMessage(messageId, target);
      this.countAnswer(chatId, target);
    }

    if (!isToken && !state.policyPending) {
      const abuse = await this.ctx.ai.run("abuse_detect", chatInput(this.ctx, chat, { scenarioId: sc.id, step: chat.step, text }), AbuseOut, chatMeta(this.ctx, chat));
      if (abuse.output.abusive) {
        const n = stateOf(this.chat(chatId)!).warnings + 1;
        patchState(this.ctx.db, chatId, { policyPending: true });
        this.audit(AIRIS, "airis.abuse_detected", chatId, { severity: abuse.output.severity, abusiveCount: n, confidence: abuse.confidence });
        this.later(chatId, this.delay(), () => this.runPolicy(chatId, n));
      }
    }

    if (stateOf(this.chat(chatId)!).replies >= expectedReplies(sc, this.chat(chatId)!.step)) await this.settle(chatId);
  }

  // ---------- abuse policy ----------

  /** n = 1 or 2: respectful warning; 3: polite closure under policy. */
  private async runPolicy(chatId: string, n: number) {
    const chat = this.chat(chatId);
    if (!chat || chat.section === "ended") return;
    if (n <= 2) await this.warn(chat, n as 1 | 2, AIRIS, "auto");
    else await this.policyClose(chat);
  }

  private async warn(chat: ChatRow, n: 1 | 2, actor: string, trigger: "auto" | "agent") {
    const sc = scenarioOf(this.ctx, chat);
    const found = sc ? findTaggedStep(sc, new RegExp(`Respectful Warning ${n} of 2`, "i")) : null;
    const name = (sc?.customer.fullName ?? "").split(" ")[0];
    const text = found?.text ?? (n === 1 ? `I want to help you${name ? `, ${name}` : ""}. ${DEFAULTS.warning1}` : DEFAULTS.warning2);
    const tag = found?.tag ?? `Airis to Customer · Respectful Warning ${n} of 2`;
    if (found && found.idx > chat.step) this.enterStep(chat.id, found.idx);
    patchState(this.ctx.db, chat.id, { warnings: n, policyPending: false });
    postMessage(this.ctx, chat.id, "airis", text, tag);
    this.ctx.db.insert(schema.interventions).values({ id: `int-${randomUUID()}`, chatId: chat.id, kind: "abuse_warning", number: n, original: null, rewrite: null, at: new Date().toISOString() }).run();
    this.ctx.bus.publish({ type: "airis.abuse_warning", chatId: chat.id, number: n });
    this.audit(actor, "airis.abuse_warning", chat.id, { number: n, trigger });
    if (n === 2) {
      patchState(this.ctx.db, chat.id, { supervisorAlerted: true });
      this.ctx.bus.publish({ type: "airis.supervisor_alerted", chatId: chat.id, reason: "second_abuse_warning" });
      this.audit(AIRIS, "airis.supervisor_alerted", chat.id, { reason: "second_abuse_warning" });
    }
    const now = this.chat(chat.id)!;
    this.ctx.bus.publish({ type: "airis.updated", chatId: chat.id, ...(Emotion.safeParse(now.emotion).success ? { emotion: now.emotion as z.infer<typeof Emotion> } : {}) });
    if (sc && expectedReplies(sc, now.step) === 0) await this.settle(chat.id);
  }

  private async policyClose(chat: ChatRow) {
    const sc = scenarioOf(this.ctx, chat);
    const found = sc ? findTaggedStep(sc, /Polite Closure/i) : null;
    if (found && found.idx > chat.step) this.enterStep(chat.id, found.idx);
    postMessage(this.ctx, chat.id, "airis", found?.text ?? DEFAULTS.closure, found?.tag ?? "Airis to Customer · Polite Closure Under Policy");
    await closeChat(this.ctx, chat.id, "abuse_policy", AIRIS, "abuse_policy");
  }

  /** POST /v1/chats/:id/interventions: the agent triggers a warning by hand. Same effects as the automatic one. */
  intervene(chatId: string, number: 1 | 2, actor: string): Promise<AirisPanel> {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const sent = stateOf(chat).warnings;
      if (number <= sent) throw new HttpError(409, `Warning ${number} of 2 has already been sent`);
      if (number > sent + 1) throw new HttpError(409, `Send warning ${sent + 1} of 2 first`);
      await this.warn(chat, number, actor, "agent");
      return buildPanel(this.ctx, this.mustChat(chatId));
    });
  }

  // ---------- agent actions ----------

  /** POST /v1/chats/:id/actions. inquiry (2 and up) points the action at an added inquiry; omitted means the chat's own account, as before. */
  action(chatId: string, type: ActionType, actor: string, auto: boolean, inquiry?: number) {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const sc = scenarioOf(this.ctx, chat);
      const state = stateOf(chat);
      if (type === "request_authorisation") return this.requestAuthorisation(chat, inquiry ?? state.activeInquiry, actor);
      if (type === "verify_identity" && inquiry && inquiry >= 2) return this.verifyInquiry(chat, inquiry, actor, auto);
      let result = "noop";
      if (type === "pulse_check") {
        const next = sc?.steps[chat.step + 1];
        if (sc && chat.step === 0 && next?.trigger === "airis_auto" && !isPolicyStep(next) && state.replies >= expectedReplies(sc, 0)) {
          await this.runStep(chat, sc, 1, "pulse_check");
          result = "sent";
        } else result = "already_sent";
      } else if (chat.verified || state.verifyRequested) {
        result = chat.verified ? "already_verified" : "already_requested";
      } else {
        const scripted = sc && sc.steps[chat.step].nextAgentAction === "Verify Identity" && sc.steps[chat.step + 1]?.trigger === "agent_action";
        if (scripted && state.replies < expectedReplies(sc, chat.step)) throw new HttpError(409, "Wait for the customer to reply first");
        patchState(this.ctx.db, chatId, { verifyRequested: true, verifyOrder: [...state.verifyOrder.filter((n) => n !== 1), 1] });
        if (scripted) await this.runStep(chat, sc, chat.step + 1, "agent_action");
        else {
          postMessage(this.ctx, chatId, "airis", DEFAULTS.verifyQuestion, DEFAULTS.verifyTag);
        }
        result = "requested";
      }
      this.audit(actor, `chat.action.${type}`, chatId, { result, auto, step: this.mustChat(chatId).step });
      return buildPanel(this.ctx, this.mustChat(chatId));
    });
  }

  // ---------- inquiries (docs/multi-inquiry.md) ----------

  /** The added inquiry's row, or a 404/409 that says why it cannot be used. */
  private addedInquiry(chat: ChatRow, number: number) {
    if (number < 2) throw new HttpError(409, "Inquiry 1 is the chat's own account");
    const row = inquiryRows(this.ctx, chat.id).find((r) => r.number === number);
    if (!row) throw new HttpError(404, `Inquiry ${number} is not in this chat`);
    return row;
  }

  private patchInquiry(chatId: string, number: number, patch: Partial<typeof schema.chatInquiries.$inferInsert>) {
    this.ctx.db.update(schema.chatInquiries).set(patch).where(eq(schema.chatInquiries.id, `${chatId}-${number}`)).run();
  }

  private tagMessage(messageId: string, number: number) {
    this.ctx.db.update(schema.messages).set({ inquiry: number }).where(eq(schema.messages.id, messageId)).run();
  }

  /** An internal note in the thread: Airis writes it for the agent only, so it is not a customer-facing message and costs no WhatsApp message. */
  private postNote(chatId: string, text: string, tag: string, inquiry: number) {
    const msg = { id: `msg-${randomUUID()}`, chatId, sender: "airis" as const, text, tag, checkResult: null, sentAt: new Date().toISOString(), inquiry };
    this.ctx.db.insert(schema.messages).values(msg).run();
    this.ctx.bus.publish({ type: "message.received", chatId, from: "airis", text });
  }

  private verifyInquiry(chat: ChatRow, number: number, actor: string, auto: boolean) {
    const row = this.addedInquiry(chat, number);
    const v = viewOf(this.ctx, chat, number)!;
    if (needsAuthorisation(v)) throw new HttpError(409, "authorisation_required: the account holder must authorise before identity checks start");
    let result = "requested";
    if (row.verified) result = "already_verified";
    else if (row.verifyRequested) result = "already_requested";
    else {
      const agent = chat.agentId ? this.ctx.db.select().from(schema.agents).where(eq(schema.agents.id, chat.agentId)).get() : undefined;
      const first = (agent?.name ?? "").split(/\s+/)[0] || "your agent";
      this.patchInquiry(chat.id, number, { verifyRequested: true });
      const state = stateOf(chat);
      patchState(this.ctx.db, chat.id, { verifyOrder: [...state.verifyOrder.filter((n) => n !== number), number] });
      postMessage(this.ctx, chat.id, "airis", fillAccount(accountsOf(this.ctx).verifyQuestion, v), `Airis to Customer · Verify Identity, Sent for ${first}`, null, new Date().toISOString(), number);
    }
    this.audit(actor, "chat.action.verify_identity", chat.id, { result, auto, step: chat.step, inquiry: number });
    this.ctx.bus.publish({ type: "airis.updated", chatId: chat.id });
    return buildPanel(this.ctx, this.mustChat(chat.id));
  }

  private requestAuthorisation(chat: ChatRow, number: number, actor: string) {
    const row = this.addedInquiry(chat, number);
    if (row.relation !== "third_party") throw new HttpError(409, "authorisation_not_needed: this account has the same owner as inquiry 1");
    let result = "requested";
    if (row.authorisation === "granted") result = "already_granted";
    else if (row.authorisation === "requested") result = "already_requested";
    else {
      const v = viewOf(this.ctx, chat, number)!;
      this.patchInquiry(chat.id, number, { authorisation: "requested" });
      this.postNote(chat.id, fillAccount(accountsOf(this.ctx).authorisation.requestNote, v), "Airis Note · Authorisation Requested, Not Sent to Customer", number);
      this.audit(actor, "chat.inquiry_authorisation_requested", chat.id, { inquiry: number, customerId: row.customerId, simulated: true });
    }
    this.audit(actor, "chat.action.request_authorisation", chat.id, { result, inquiry: number });
    this.ctx.bus.publish({ type: "airis.updated", chatId: chat.id });
    return buildPanel(this.ctx, this.mustChat(chat.id));
  }

  /** A token answer for inquiry n (2 and up): count it, and at 3 of 3 mark the inquiry verified. */
  private countAnswer(chatId: string, number: number) {
    const row = inquiryRows(this.ctx, chatId).find((r) => r.number === number);
    if (!row || row.verified) return;
    const passed = Math.min(3, row.verifyPassed + 1);
    this.patchInquiry(chatId, number, { verifyPassed: passed, verified: passed >= 3 });
    if (passed >= 3) {
      this.ctx.bus.publish({ type: "airis.verified", chatId, passed: 3, of: 3, inquiry: number });
      this.audit(AIRIS, "airis.inquiry_verified", chatId, { number, passed: 3, of: 3, method: "airis", values: "tokens only" });
    }
  }

  /** POST /v1/chats/:id/accounts/search. Audited chat.account_search with counts only: the query is never written anywhere. */
  searchAccounts(chatId: string, body: { query: string; type: z.infer<typeof AccountSearchResponse>["type"]; messageId?: string }, actor: string) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const out = searchAccounts(this.ctx, chat, this.refs, body);
      this.audit(actor, "chat.account_search", chatId, { type: out.type, detectedType: out.detectedType, matches: out.matches.length });
      return out;
    });
  }

  /** POST /v1/chats/:id/inquiries: adds the next inquiry for a searched account and makes it active. */
  addInquiry(chatId: string, body: { ref: string; topic: string; messageId?: string }, actor: string) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const customerId = this.refs.customerOf(chatId, body.ref);
      if (!customerId) throw new HttpError(404, "invalid_ref: search again, that account reference is unknown or has expired");
      if (!accountsOf(this.ctx).topics.some((t) => t.name === body.topic)) throw new HttpError(400, "Invalid request. body.topic: choose one of the listed topics");
      const views = inquiryViews(this.ctx, chat);
      if (views.some((v) => v.customer.id === customerId)) throw new HttpError(409, "This account is already an inquiry in this chat");
      if (views.length - 1 >= MAX_ADDED) throw new HttpError(409, `A chat can hold at most ${MAX_ADDED} added inquiries`);
      const other = this.ctx.db.select().from(schema.customers).where(eq(schema.customers.id, customerId)).get();
      if (!other) throw new HttpError(404, "Account not found");
      if (body.messageId) {
        const m = this.ctx.db.select().from(schema.messages).where(eq(schema.messages.id, body.messageId)).get();
        if (!m || m.chatId !== chatId) throw new HttpError(404, "That message is not in this chat");
      }
      const number = Math.max(...views.map((v) => v.number)) + 1;
      const relation = relationOf(views[0].customer, other);
      this.ctx.db.insert(schema.chatInquiries).values({ id: `${chatId}-${number}`, chatId, number, customerId, topic: body.topic, relation, sourceMessageId: body.messageId ?? null, createdAt: new Date().toISOString(), createdBy: actor }).run();
      if (body.messageId) this.tagMessage(body.messageId, number);
      patchState(this.ctx.db, chatId, { activeInquiry: number });
      this.refs.drop(body.ref);
      this.audit(actor, "chat.inquiry_added", chatId, { number, relation, topic: body.topic, customerId });
      this.ctx.bus.publish({ type: "airis.updated", chatId });
      return number;
    });
  }

  /** POST /v1/chats/:id/inquiries/active */
  selectInquiry(chatId: string, number: number, actor: string) {
    return this.lock(chatId, () => {
      const chat = this.mustChat(chatId);
      if (!viewOf(this.ctx, chat, number)) throw new HttpError(404, `Inquiry ${number} is not in this chat`);
      if (stateOf(chat).activeInquiry !== number) {
        patchState(this.ctx.db, chatId, { activeInquiry: number });
        this.audit(actor, "chat.inquiry_selected", chatId, { number });
        this.ctx.bus.publish({ type: "airis.updated", chatId });
      }
      return buildPanel(this.ctx, this.mustChat(chatId));
    });
  }

  /** Simulator only: the account holder approves. Sets granted, adds the approved note, audits inquiry.authorisation_granted. */
  grantAuthorisation(chatId: string, number: number, actor: string) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const row = this.addedInquiry(chat, number);
      if (row.relation !== "third_party" || row.authorisation !== "requested") throw new HttpError(409, "No authorisation request is waiting for this inquiry");
      this.patchInquiry(chatId, number, { authorisation: "granted" });
      this.postNote(chatId, fillAccount(accountsOf(this.ctx).authorisation.approvedNote, viewOf(this.ctx, chat, number)!), "Airis Note · Authorisation Granted, Not Sent to Customer", number);
      this.audit(actor, "inquiry.authorisation_granted", chatId, { inquiry: number, method: "simulated_holder_approval", customerId: row.customerId });
      this.ctx.bus.publish({ type: "airis.updated", chatId });
    });
  }

  /** Simulator only: what the simulated customer does next for an added inquiry (a token answer, an approval, or nothing). Tokens only. */
  inquiryTurn(chatId: string) {
    const chat = this.mustChat(chatId);
    if (!chat.agentId || chat.section === "ended") return { action: "none" as const };
    const rows = inquiryRows(this.ctx, chatId);
    const waiting = waitingInquiry(this.ctx, chat, stateOf(chat));
    if (waiting && waiting >= 2) {
      const row = rows.find((r) => r.number === waiting)!;
      const text = accountsOf(this.ctx).simulatorAnswers[row.verifyPassed];
      if (text) return { action: "answer" as const, inquiry: waiting, text };
    }
    const asking = rows.find((r) => r.relation === "third_party" && r.authorisation === "requested");
    return asking ? { action: "authorise" as const, inquiry: asking.number } : { action: "none" as const };
  }

  // ---------- agent messages ----------

  /**
   * POST /v1/chats/:id/messages. Airis checks the text first; a blocked message never reaches the customer.
   * With reply consolidation on for the chat's queue the reply then goes through the rules of docs/reply-consolidation.md section 3
   * (greeting-only, exceptions, hold and merge); with it off the reply goes out at once, exactly as before. `now` is for tests.
   *
   * docs/behavioral-intelligence.md adds, in this order: the cooldown's controlled exceptions (5.3), the burst guard (5.5), message
   * optimization advice in recommend mode (5.7, rules only), then response validation (5.6) on the text that would go out.
   */
  send(chatId: string, body: SendBody, actor: string, now: Date = new Date()) {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const sc = scenarioOf(this.ctx, chat);
      const state = stateOf(chat);
      const rc = consolidationOn(this.ctx, chat) ? readReplySettings(this.ctx) : null;
      const recommend = rc?.mode === "recommend";
      // 5.7: a decision on optimization advice says which text goes out.
      const decision = recommend && body.advice ? this.adviceDecision(state, body.advice, body.text, rc!) : null;
      const useRewrite = !decision && !!body.useRewrite && !!state.lastBlock;
      const text = decision ? decision.text : useRewrite ? state.lastBlock!.rewrite : body.text;

      // Message Sent and the Send Pause (docs/send-pause.md): refused before anything is checked, written or audited, unless the draft is
      // essential content or the agent gives a reason (5.3). Not on a channel without one (Email).
      const pacing = readPacingSettings(this.ctx);
      const pass = this.pauseGate(chat, text, body, pacing, now);
      // Burst guard (5.5): one warning per burst while the customer is still explaining.
      const burst = this.burstGate(chat, state, body, pacing, actor, now);

      // LM5: the same text again within the debounce time changes nothing and makes no AI call.
      const last = state.lastSend;
      if (rc && !decision && last && last.text === text && last.sendAnyway === !!body.sendAnyway && now.getTime() - Date.parse(last.at) < rc.debounceSeconds * 1000) {
        this.audit(actor, "chat.message_debounced", chatId, { length: text.length });
        return SendMessageResponse.parse({ message: null, check: last.check, consolidation: { status: "debounced", rule: null, title: null, text: null, hold: state.hold, delivered: [] } });
      }

      // Message optimization (5.7, recommend mode): advice before transmission, from the rules alone. Nothing is held or sent.
      if (recommend && !decision && !useRewrite) {
        const optimization = this.adviseOptimization(chat, text, actor, now);
        if (optimization) return SendMessageResponse.parse({ message: null, check: { result: "passed" }, optimization });
      }

      // No Next Step (docs/next-step-audit-trail.md): rules only, so a flagged draft costs no model call and no ai_usage row.
      const nsFlag = useRewrite ? null : this.nextStepFlagOf(chat, text);
      if (nsFlag && !body.skipNextStep) {
        this.audit(actor, "chat.next_step_flagged", chatId, { rule: nsFlag.rule.id, ruleVersion: nsFlag.rule.version, length: text.length, step: chat.step });
        return SendMessageResponse.parse({ message: null, check: { result: "passed" }, nextStep: nsFlag });
      }

      const { confidence: _confidence, ...raw } = await checkMessage(this.ctx, chat, text);
      // Response validation (5.6): the rules always run; the check above is the model column. The verdict decides what happens next.
      const { validation, check, flagged } = validateResponse(this.ctx, { chat, text, check: raw, nextStep: nsFlag, stage: "send", actor });
      const complete = !sc || state.replies >= expectedReplies(sc, chat.step);

      if (check.result === "blocked") {
        const rewrite = check.rewrite ?? null;
        this.ctx.db.insert(schema.interventions).values({ id: `int-${randomUUID()}`, chatId, kind: "message_block", number: null, original: text, rewrite, at: new Date().toISOString() }).run();
        const nxt = sc?.steps[chat.step + 1];
        if (sc && complete && nxt?.trigger === "agent_action" && hasBlock(nxt)) {
          this.enterStep(chatId, chat.step + 1);
          await this.settle(chatId);
        }
        patchState(this.ctx.db, chatId, { lastBlock: rewrite ? { original: text, reason: check.reason ?? "unconfirmed_promise", rewrite } : null });
        this.ctx.bus.publish({ type: "airis.check", chatId, check });
        this.audit(actor, "chat.message_blocked", chatId, { messageId: null, check: check.result, reason: check.reason ?? null, length: text.length, useRewrite, step: this.mustChat(chatId).step });
        return SendMessageResponse.parse({ message: null, check, validation });
      }
      // Warn: not sent until the agent acknowledges (never a block). Nothing is written but the decision log.
      if (validation.verdict === "warn") {
        if (!body.acknowledgeWarnings) return SendMessageResponse.parse({ message: null, check, validation });
        this.audit(actor, "chat.validation_acknowledged", chatId, { validationId: validation.validationId, criteria: flagged.filter((f) => f.action === "warn").map((f) => f.criterion) });
      }

      // The send is accepted: the cooldown exception or override and the burst override are recorded now, with what they let through.
      if (pass) this.audit(actor, pass.action, chatId, pass.payload);
      if (burst) this.audit(actor, "chat.burst_guard_overridden", chatId, burst);
      this.ctx.bus.publish({ type: "airis.check", chatId, check });
      // Send Anyway on a reply the rule would have stopped: the agent stays accountable.
      if (nsFlag) this.audit(actor, "chat.next_step_overridden", chatId, { rule: nsFlag.rule.id, ruleVersion: nsFlag.rule.version, length: text.length, step: chat.step });
      this.noteNextStepGiven(chat, text, !!body.sendAnyway || !!nsFlag);
      // Articulator AI: an offered version (or the Explain Simply text) sent as it was offered is tagged and audited. Anything else is a normal reply.
      const style = body.articulated && !useRewrite ? matchArticulated(chat, text) : null;
      if (style) {
        patchArticulator(this.ctx.db, chatId, (a) => ({ adjusted: [...a.adjusted, draftHash(text)].slice(-20) }));
        const options = style === "articulate" ? offeredFor(chat, text)?.options : undefined;
        this.audit(actor, "articulator.version_used", chatId, { style, draftHash: draftHash(text), ...(options ?? {}) });
      }
      if (!rc || recommend) {
        // Queue off, or recommend mode (nothing is held): the reply goes out at once.
        const message = await this.postAgent(chatId, text, null, now, useRewrite ? "rewrite" : style ? "adjusted" : "plain");
        if (decision) this.recordDecision(chat, decision, text, message.id, actor, now);
        if (recommend) patchState(this.ctx.db, chatId, { advice: null, lastSend: { text, sendAnyway: !!body.sendAnyway, at: now.toISOString(), check } });
        this.audit(actor, "chat.message_sent", chatId, { messageId: message.id, check: check.result, reason: check.reason ?? null, length: text.length, useRewrite, step: this.mustChat(chatId).step, ...(decision ? { adviceId: decision.advice.id, choice: decision.choice } : {}) });
        return SendMessageResponse.parse({ message, check, validation, consolidation: { status: "sent", rule: decision ? decision.advice.kind : null, title: null, text: null, hold: null, delivered: [message] } });
      }

      patchState(this.ctx.db, chatId, { lastBlock: null, lastSend: { text, sendAnyway: !!body.sendAnyway, at: now.toISOString(), check } });
      return this.consolidate(chat, text, body, check, actor, now, validation);
    });
  }

  /**
   * 5.3: while the cooldown runs, essential content (an enabled payment, legal, link or document exception) goes out when essentialBypass
   * is on; otherwise a resend with pauseOverride goes out when overridesAllowed. Anything else is the 409, listing the override reasons.
   * Returns the audit row to write once the send is accepted, or null when there is no cooldown.
   */
  private pauseGate(chat: ChatRow, text: string, body: SendBody, pacing: ReturnType<typeof readPacingSettings>, now: Date): { action: string; payload: Record<string, unknown> } | null {
    const pausedUntil = sendPausedUntil(messagesOf(this.ctx.db, chat.id), sendPauseSecFor(chat.channel, readChatTiming(this.ctx).sendPauseSec, pacing.liveChatPauseSec), now);
    if (!pausedUntil) return null;
    const kind = pacing.essentialBypass ? detectException(text, readReplySettings(this.ctx).exceptions) : null;
    if (kind) return { action: "chat.send_pause_exception", payload: { kind, pausedUntil } };
    if (body.pauseOverride && pacing.overridesAllowed) return { action: "chat.send_pause_override", payload: { reason: body.pauseOverride.reason, note: body.pauseOverride.note ?? null, pausedUntil } };
    const message = sendPausedMessage(pausedUntil, now);
    const labels = this.ctx.scenarios.validation.pacing.overrideReasons;
    const overrideReasons = pacing.overridesAllowed ? PauseOverrideReason.options.map((reason) => ({ reason, label: labels[reason] })) : [];
    throw new HttpError(409, message, { code: "send_paused", message, pausedUntil, overrideReasons });
  }

  /** 5.5: a send while the customer's burst is still settling gets one 409 per burst (audited chat.burst_guard_warned). ignoreBurst sends. */
  private burstGate(chat: ChatRow, state: ChatState, body: SendBody, pacing: ReturnType<typeof readPacingSettings>, actor: string, now: Date): Record<string, unknown> | null {
    if (pacing.burstGuard !== "warn") return null;
    const burst = customerBurst(chat, messagesOf(this.ctx.db, chat.id), this.ctx.scenarios.channels, { settleSec: pacing.burstSettleSec, now });
    if (!burst?.settlesAt) return null;
    if (body.ignoreBurst) return { count: burst.count, firstAt: burst.firstAt, settlesAt: burst.settlesAt };
    if (state.burstWarned === burst.firstAt) return null;
    patchState(this.ctx.db, chat.id, { burstWarned: burst.firstAt });
    this.audit(actor, "chat.burst_guard_warned", chat.id, { count: burst.count, firstAt: burst.firstAt, settlesAt: burst.settlesAt });
    const seconds = Math.max(1, Math.ceil((Date.parse(burst.settlesAt) - now.getTime()) / 1000));
    const message = this.ctx.scenarios.validation.pacing.burstSettling.replace("{count}", String(burst.count)).replace("{seconds}", String(seconds));
    throw new HttpError(409, message, BurstSettlingError.parse({ code: "burst_settling", message, settlesAt: burst.settlesAt, count: burst.count }));
  }

  /** 5.7: the advice for a draft, kept in reply_interventions (WhatsApp) or the audit row (Live Chat), and the chat state until the agent decides. Null when none applies. */
  private adviseOptimization(chat: ChatRow, text: string, actor: string, now: Date): OptimizationAdvice | null {
    const draft = adviseDraft(this.ctx, chat, text, stateOf(this.mustChat(chat.id)).suggestion, now);
    if (!draft) return null;
    const at = now.toISOString();
    const id = loggedChannel(this.ctx, chat) ? `${LIVE_INTERVENTION_PREFIX}${randomUUID()}` : `adv-${randomUUID()}`;
    logIntervention(this.ctx, chat, { id, kind: "optimization_advised", rule: draft.kind, originals: [text], finalText: null, recommendation: draft.recommendation, adviceId: id, actorId: actor, at });
    patchState(this.ctx.db, chat.id, { advice: { id, kind: draft.kind, original: text, recommendation: draft.recommendation, substantive: draft.substantive, at } });
    // Channels without reply_interventions rows (Live Chat) keep the original and the recommendation in the audit row instead (redacted).
    const texts = loggedChannel(this.ctx, chat) ? {} : { original: text, recommendation: draft.recommendation };
    this.audit(actor, "chat.optimization_advised", chat.id, { adviceId: id, kind: draft.kind, substantive: draft.substantive, recommended: !!draft.recommendation, preserved: draft.preserved.length, length: text.length, ...texts });
    return OptimizationAdvice.parse({ adviceId: id, ...draft });
  }

  /** The text a decision on advice sends. 409 when the advice is not this chat's current advice, or the choice is not available. */
  private adviceDecision(state: ChatState, choice: NonNullable<SendBody["advice"]>, typed: string, rc: ReturnType<typeof readReplySettings>) {
    const advice = state.advice;
    if (!advice || advice.id !== choice.adviceId) throw new HttpError(409, "This advice is no longer current. Send the reply again.");
    if (choice.choice === "recommended") {
      if (!advice.recommendation) throw new HttpError(409, this.ctx.scenarios.validation.optimization.keepWriting);
      return { advice, choice: choice.choice, text: advice.recommendation };
    }
    if (choice.choice === "original") {
      if (advice.kind === "greeting_only" && rc.greetingMode === "block") throw new HttpError(409, this.ctx.scenarios.waCost.notices.greetingBlocked.text);
      return { advice, choice: choice.choice, text: advice.original };
    }
    return { advice, choice: choice.choice, text: typed };
  }

  /** The decision row (same advice_id as the advice row) and its audit. A substantive recommendation sent is the agent's approval. */
  private recordDecision(chat: ChatRow, decision: NonNullable<ReturnType<Engine["adviceDecision"]>>, finalText: string, messageId: string, actor: string, now: Date) {
    const at = now.toISOString();
    const { advice, choice } = decision;
    const kind = choice === "recommended" ? "recommendation_sent" : choice === "original" ? "sent_as_written" : "combined_reply_sent";
    const outcome = choice === "original" ? "estimated" : "confirmed";
    const approved = choice === "recommended" && advice.substantive;
    logIntervention(this.ctx, chat, { kind, rule: advice.kind, originals: [advice.original], finalText, recommendation: advice.recommendation, adviceId: advice.id, avoided: outcome === "confirmed" ? 1 : 0, outcome, approvedBy: approved ? actor : null, approvedAt: approved ? at : null, actorId: actor, at });
    const texts = loggedChannel(this.ctx, chat) ? {} : { original: advice.original, recommendation: advice.recommendation, finalText };
    this.audit(actor, "chat.optimization_decided", chat.id, { adviceId: advice.id, kind: advice.kind, choice, outcome, approved, messageId, ...texts });
  }

  /**
   * Posts one agent message and moves the scripted step on when the current step is complete (the step advances at delivery only).
   * Articulator AI: when the scenario has a confusion and this message uses one of its terms (once per chat), the step does not advance:
   * the simulated customer will say they did not follow, and the agent's next message moves the step on.
   */
  private async postAgent(chatId: string, text: string, tag: string | null, now: Date, mode: "plain" | "rewrite" | "adjusted" = "plain") {
    const chat = this.mustChat(chatId);
    const sc = scenarioOf(this.ctx, chat);
    const state = stateOf(chat);
    const complete = !sc || state.replies >= expectedReplies(sc, chat.step);
    const confusion = sc?.articulator?.confusion;
    const confuse = !!confusion && !state.articulator.confused && findAll(text, confusion.terms).length > 0;
    const adv = sc && complete && !confuse ? nextAgentMessageStep(sc, chat.step) : null;
    const finalTag = tag ?? (mode === "adjusted" ? this.ctx.scenarios.articulator.copy.adjustedTag : (adv?.tag ?? (mode === "rewrite" ? "Articulator AI · Passed by Airis" : "Passed by Airis")));
    if (adv) this.enterStep(chatId, adv.idx);
    else patchState(this.ctx.db, chatId, { lastBlock: null });
    // Live: the suggestion answered the customer's last message, and the agent has now replied.
    if (sc?.world === "ewallet" && state.suggestion) patchState(this.ctx.db, chatId, { suggestion: null });
    const m = postMessage(this.ctx, chatId, "agent", text, finalTag, "passed", now.toISOString());
    // Pending party (docs/behavioral-intelligence.md 5.4): a delivered reply that says the customer now waits on another team or an outside party.
    onAgentMessageDelivered(this.ctx, chatId, m, now);
    if (confuse) patchArticulator(this.ctx.db, chatId, () => ({ confused: true, pendingConfusion: { messageId: m.id } }));
    if (adv && sc && expectedReplies(sc, adv.idx) === 0) await this.settle(chatId);
    return { id: m.id, sender: "agent" as const, text: m.text, tag: m.tag, sentAt: m.sentAt, verificationCheck: null, inquiry: null, accountHint: null, readerVerdict: null, articulatorHint: null, customerFacing: true };
  }

  private agentName(agentId: string | null) {
    return (agentId && this.ctx.db.select({ n: schema.agents.name }).from(schema.agents).where(eq(schema.agents.id, agentId)).get()?.n) || "Agent";
  }

  private topicOf(chat: ChatRow): string | null {
    const sc = scenarioOf(this.ctx, chat);
    return classify(this.ctx, chat, stateOf(chat), sc?.handoverSummary ?? "")?.scenarioId ?? null;
  }

  /** Reply rules for a reply that passed the Airis check: greeting-only, exceptions, then the hold (docs/reply-consolidation.md section 3). */
  private async consolidate(chat: ChatRow, text: string, body: { sendAnyway?: boolean }, check: z.infer<typeof SendMessageResponse>["check"], actor: string, now: Date, validation: ResponseValidation | null = null) {
    const chatId = chat.id;
    const wa = this.ctx.scenarios.waCost;
    const rc = readReplySettings(this.ctx);
    const state = stateOf(this.mustChat(chatId));
    const j = judge(this.ctx, chat.customerId, text);
    const at = now.toISOString();
    const log = (kind: string, rule: string | null, originals: string[], finalText: string | null, avoided = 0) => logIntervention(this.ctx, chat, { kind, rule, originals, finalText, avoided, actorId: actor, at });
    const done = (message: z.infer<typeof SendMessageResponse>["message"], c: unknown) => SendMessageResponse.parse({ message, check, consolidation: c, validation });

    if (j.kind === "greeting_only") {
      if (rc.greetingMode === "block" || !body.sendAnyway) {
        const blocked = rc.greetingMode === "block";
        log(blocked ? "greeting_blocked" : "greeting_warned", "greeting_only", [text], null);
        patchState(this.ctx.db, chatId, { pendingGreeting: text });
        this.audit(actor, blocked ? "chat.greeting_blocked" : "chat.greeting_warned", chatId, { length: text.length });
        const n = blocked ? wa.notices.greetingBlocked : wa.notices.greetingWarning;
        return done(null, { status: blocked ? "greeting_blocked" : "greeting_warning", rule: "greeting_only", title: n.title, text: n.text, hold: state.hold, delivered: [] });
      }
      log("greeting_sent_anyway", "greeting_only", [text], text);
      patchState(this.ctx.db, chatId, { pendingGreeting: null });
    }

    // FR6: exceptions are never merged. The held reply goes out first, then this one.
    const topic = this.topicOf(chat);
    const topicRule = rc.exceptions.find((e) => e.kind === "topic_change");
    const exKind = j.exception ?? (topicRule?.enabled && state.hold && topicChanged(state.holdMeta?.topics.at(-1), topic) ? ("topic_change" as const) : null);
    if (exKind) {
      const delivered: Array<NonNullable<z.infer<typeof SendMessageResponse>["message"]>> = [];
      if (state.hold) delivered.push((await this.deliverHold(chatId, now, "exception", actor))!);
      const label = rc.exceptions.find((e) => e.kind === exKind)?.label ?? exKind;
      const m = await this.postAgent(chatId, text, wa.tags.exception.replace("{agent}", this.agentName(chat.agentId)).replace("{label}", label), now);
      delivered.push(m);
      log("exception_sent", `exception_${exKind}`, [text], text);
      this.audit(actor, "chat.message_sent", chatId, { messageId: m.id, exception: exKind, length: text.length, step: this.mustChat(chatId).step });
      return done(m, { status: "sent", rule: `exception_${exKind}`, title: wa.notices.exceptionSent.title, text: label, hold: null, delivered });
    }

    // Hold: the reply joins the hold; the due time moves to now + the hold timer (never past first part + 60 s).
    const parts: HoldPart[] = [...(state.hold?.parts ?? []), { text, at, kind: j.kind === "waiting_note" ? "waiting_note" : "reply" }];
    const due = holdDue(parts, { holdSeconds: rc.holdSeconds, waitingNoteMaxHoldSeconds: rc.waitingNoteMaxHoldSeconds });
    const hold = { parts, mergedText: mergeParts(parts), dueAt: due.dueAt, capAt: due.capAt, reason: due.reason };
    const pending = stateOf(this.mustChat(chatId)).pendingGreeting;
    patchState(this.ctx.db, chatId, { hold, holdMeta: { topics: [...(state.holdMeta?.topics ?? []), topic], greetings: [...(state.holdMeta?.greetings ?? []), ...(pending ? [pending] : [])] }, pendingGreeting: null });
    const isNote = j.kind === "waiting_note";
    if (parts.length === 1) log("held", isNote ? "waiting_note" : "hold", [text], null);
    else {
      log("merged", "merge", parts.map((p) => p.text), hold.mergedText);
      if (!isNote && parts.slice(0, -1).some((p) => p.kind === "waiting_note")) log("waiting_note_replaced", "waiting_note", parts.map((p) => p.text), hold.mergedText);
    }
    this.ctx.bus.publish({ type: "reply.hold_changed", chatId, status: "held" });
    this.audit(actor, "chat.message_held", chatId, { parts: parts.length, reason: hold.reason, dueAt: hold.dueAt, length: text.length });
    return done(null, { status: "held", rule: isNote ? "waiting_note" : parts.length > 1 ? "merge" : "hold", title: wa.notices.held.title, text: isNote ? wa.notices.waitingNote.text : null, hold, delivered: [] });
  }

  /** Delivers the hold as one message (the merged text), tagged, and logs it. Called with the chat's lock held. */
  private async deliverHold(chatId: string, now: Date, cause: "due" | "send_now" | "exception" | "close", actor: string) {
    const chat = this.mustChat(chatId);
    const state = stateOf(chat);
    const hold = state.hold;
    if (!hold) return null;
    const wa = this.ctx.scenarios.waCost;
    const agent = this.agentName(chat.agentId);
    // The tag, the audit payload and Messages Avoided all count the parts actually held and merged. A warned greeting that was never sent is not a part.
    const count = hold.parts.length;
    // A single part the agent sent as an offered Articulator AI version keeps that tag; a merged delivery keeps its "N Replies Sent as 1" tag.
    const adjusted = count < 2 && state.articulator.adjusted.includes(draftHash(hold.mergedText));
    const tag = adjusted ? null : count >= 2 ? wa.tags.merged.replace("{agent}", agent).replace("{count}", String(count)) : wa.tags.afterHold.replace("{agent}", agent);
    const avoided = count - 1;
    patchState(this.ctx.db, chatId, { hold: null, holdMeta: null });
    const m = await this.postAgent(chatId, hold.mergedText, tag, now, adjusted ? "adjusted" : "plain");
    const texts = hold.parts.map((p) => p.text);
    const hasNote = hold.parts.some((p) => p.kind === "waiting_note");
    logIntervention(this.ctx, chat, avoided
      ? { kind: "merged_sent", rule: hasNote ? "waiting_note" : "merge", originals: texts, finalText: hold.mergedText, avoided, actorId: actor, at: now.toISOString() }
      : { kind: "sent_after_hold", rule: hold.parts[0].kind === "waiting_note" ? "waiting_note" : "hold", originals: texts, finalText: hold.mergedText, avoided: 0, actorId: actor, at: now.toISOString() });
    this.ctx.bus.publish({ type: "reply.hold_changed", chatId, status: "delivered" });
    this.audit(actor, "chat.message_sent", chatId, { messageId: m.id, parts: hold.parts.length, messagesAvoided: avoided, cause, length: hold.mergedText.length, step: this.mustChat(chatId).step });
    return m;
  }

  /** Scheduler: delivers the hold when it is due. */
  deliverDue(chatId: string, now: Date) {
    return this.lock(chatId, async () => {
      const chat = this.chat(chatId);
      const hold = chat && stateOf(chat).hold;
      if (!chat || !hold || chat.section === "ended" || Date.parse(hold.dueAt) > now.getTime()) return null;
      return this.deliverHold(chatId, now, "due", "airis");
    });
  }

  /** POST /v1/chats/:id/hold/send (Send Now). */
  holdSend(chatId: string, actor: string, now: Date = new Date()) {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const hold = stateOf(chat).hold;
      if (!hold) throw new HttpError(409, "Nothing is held for this chat");
      const avoided = hold.parts.length - 1;
      const message = (await this.deliverHold(chatId, now, "send_now", actor))!;
      this.audit(actor, "chat.hold_sent", chatId, { messageId: message.id, parts: hold.parts.length, messagesAvoided: avoided });
      return { chatId, message, messagesAvoided: avoided };
    });
  }

  /** POST /v1/chats/:id/hold/cancel (Edit): the parts go back to the composer. */
  holdCancel(chatId: string, actor: string, now: Date = new Date()) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const hold = stateOf(chat).hold;
      if (!hold) throw new HttpError(409, "Nothing is held for this chat");
      patchState(this.ctx.db, chatId, { hold: null, holdMeta: null });
      logIntervention(this.ctx, chat, { kind: "hold_cancelled", rule: "hold", originals: hold.parts.map((p) => p.text), finalText: null, avoided: 0, actorId: actor, at: now.toISOString() });
      this.ctx.bus.publish({ type: "reply.hold_changed", chatId, status: "cancelled" });
      this.audit(actor, "chat.hold_cancelled", chatId, { parts: hold.parts.length });
      return { chatId, parts: hold.parts.map((p) => p.text), composerText: hold.mergedText };
    });
  }

  /** LM1/LM2: the rolling context analysis, once per customer message. Stored as chats.state.analysis { version, summary, ... }. */
  private async analyse(chat: ChatRow, text: string) {
    if (!consolidationOn(this.ctx, chat)) return;
    const version = customerMessageCount(this.ctx, chat.id);
    const prior = stateOf(this.mustChat(chat.id)).analysis;
    if (prior?.version === version) return;
    const sc = scenarioOf(this.ctx, chat);
    const input = { scenarioId: sc?.id ?? null, step: chat.step, summary: prior?.summary ?? "", last: recentTranscript(this.ctx, chat.id, 4), newMessage: redact(text) };
    const run = await this.ctx.ai.run("context_analysis", input, ContextAnalysisOut, chatMeta(this.ctx, chat));
    patchState(this.ctx.db, chat.id, { analysis: { version, ...run.output } });
  }

  /** The rule-based advice for a draft. No model call: the web asks for it while the agent types (LM4). */
  advisories(chat: ChatRow, text: string, cacheHit = false): DraftAdvisories {
    const none: DraftAdvisories = { greetingOnly: null, waitingNote: null, bundledQuestions: null, exception: null, cacheHit };
    if (!consolidationOn(this.ctx, chat)) return none;
    const wa = this.ctx.scenarios.waCost;
    const rc = readReplySettings(this.ctx);
    const state = stateOf(chat);
    const sc = scenarioOf(this.ctx, chat);
    const j = judge(this.ctx, chat.customerId, text);
    const exKind = j.exception ?? (rc.exceptions.find((e) => e.kind === "topic_change")?.enabled && state.hold && topicChanged(state.holdMeta?.topics.at(-1), this.topicOf(chat)) ? ("topic_change" as const) : null);
    const missing = missingQuestions(text, sc?.steps[chat.step]?.bundledQuestions ?? []);
    const n = rc.greetingMode === "block" ? wa.notices.greetingBlocked : wa.notices.greetingWarning;
    return {
      greetingOnly: j.kind === "greeting_only" ? { mode: rc.greetingMode, title: n.title, text: n.text } : null,
      // Recommend mode (5.7) holds nothing, so the waiting note copy is the optimization advice, not "will be held".
      waitingNote: j.kind !== "waiting_note" ? null : rc.mode === "recommend" ? { title: this.ctx.scenarios.validation.optimization.advice.waiting_note.title, text: this.ctx.scenarios.validation.optimization.advice.waiting_note.text } : wa.notices.waitingNote,
      bundledQuestions: missing.length ? { title: wa.notices.bundledQuestions.title, missing } : null,
      exception: exKind ? { kind: exKind, label: rc.exceptions.find((e) => e.kind === exKind)?.label ?? exKind } : null,
      cacheHit,
    };
  }

  /** POST /v1/chats/:id/messages/advise: rule-based advice while the agent types. Never calls a model; the articulator rules may audit a first flag. */
  advise(chatId: string, text: string, actor: string) {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const advisories = this.advisories(chat, text);
      const articulator = await articulatorCheck(this.ctx, chat, text, actor, false);
      const nextStep = text.length >= ADVISE_MIN_LENGTH ? this.nextStepFlagOf(chat, text) : null;
      return { chatId, text, advisories, articulator, nextStep };
    });
  }

  /**
   * POST /v1/chats/:id/messages/check: the same Airis check that send() runs, on a draft. Read-only: no message,
   * no step change, no block state, no chat event. It audits the result, never the text. The AI service meters the call.
   */
  checkDraft(chatId: string, text: string, actor: string) {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const { confidence: _confidence, ...raw } = await checkMessage(this.ctx, chat, text);
      const cacheHit = raw.cacheHit;
      const nextStep = this.nextStepFlagOf(chat, text);
      // 5.6: the same validation sending runs (stage "check" in the decision log); the check field is derived from its verdict.
      const { validation, check } = validateResponse(this.ctx, { chat, text, check: raw, nextStep, stage: "check", actor });
      this.audit(actor, "chat.draft_checked", chatId, { result: check.result, reason: check.reason ?? null, length: text.length, ...(nextStepEnabled(this.ctx) && nextStepDue(this.ctx, chat) && stepNextStep(this.ctx, chat) ? { nextStep: !!nextStep } : {}), ...(consolidationOn(this.ctx, chat) ? { cacheHit } : {}) });
      const articulator = await articulatorCheck(this.ctx, this.mustChat(chatId), text, actor);
      return CheckDraftResponse.parse({ chatId, text, check, validation, advisories: consolidationOn(this.ctx, chat) ? this.advisories(chat, text, cacheHit) : null, articulator, nextStep });
    });
  }

  /**
   * Live: remembers that a sent reply covered the next step, so the check stops for this chat. Only a verified chat counts, and a reply sent
   * with Send Anyway (or one the rule had flagged) never does. A Simulator chat keeps checking every reply, as before.
   */
  private noteNextStepGiven(chat: ChatRow, text: string, overridden: boolean) {
    if (overridden || !nextStepEnabled(this.ctx)) return;
    const ns = stepNextStep(this.ctx, chat);
    if (!ns || !isLiveScenarioId(this.ctx, chat.scenarioId) || !this.mustChat(chat.id).verified || stateOf(this.mustChat(chat.id)).nextStepGiven) return;
    if (nextStepMissing(text, ns)) return;
    patchState(this.ctx.db, chat.id, { nextStepGiven: true });
    this.audit(AIRIS, "chat.next_step_given", chat.id, { rule: this.ctx.scenarios.nextStep.rule.id, ruleVersion: this.ctx.scenarios.nextStep.rule.version });
  }

  /** No Next Step: the flag for a draft on the chat's current step, with the customer's masked first name filled in. Null when the rule does not apply. */
  private nextStepFlagOf(chat: ChatRow, text: string) {
    if (!nextStepEnabled(this.ctx) || !stepNextStep(this.ctx, chat)) return null;
    const name = this.ctx.db.select({ n: schema.customers.nameMasked }).from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get()?.n ?? "";
    return nextStepFlagFor(this.ctx, chat, text, name);
  }

  /** POST /v1/chats/:id/next-step/details: the verified details of the current step, from the scenario. Audited chat.next_step_details_retrieved. 404 when the step has none. */
  nextStepDetails(chatId: string, actor: string) {
    return this.lock(chatId, () => {
      const chat = this.mustChat(chatId);
      const details = nextStepDetails(this.ctx, chat);
      if (!details) throw new HttpError(404, "This step has no verified next-step details");
      this.audit(actor, "chat.next_step_details_retrieved", chatId, { source: details.source, ruleVersion: this.ctx.scenarios.nextStep.rule.version });
      return details;
    });
  }

  /** POST /v1/chats/:id/articulator/articulate (docs/articulate-button.md): the draft rewritten in the chosen language, tone and level. Audited articulator.articulated. */
  articulate(chatId: string, body: ArticulateRequest, actor: string) {
    return this.lock(chatId, () => articulateDraft(this.ctx, this.live(chatId), body, actor));
  }

  /** POST /v1/chats/:id/articulator/keep (Keep Mine): remembers that the agent kept this draft as written. Audited articulator.version_kept. */
  articulatorKeep(chatId: string, draftHash: string, actor: string) {
    return this.lock(chatId, () => {
      keepDraft(this.ctx, this.live(chatId), draftHash, actor);
      return { ok: true as const };
    });
  }

  /**
   * POST /v1/chats/:id/waiting (docs/waiting-switch.md, docs/behavioral-intelligence.md 5.4): the agent says who the customer waits on.
   * Asking for the side the last-message rule already gives (agent or customer) clears the switch. internal and external are always
   * stored, with the agent's note or the party's default note. Audited chat.waiting_set; publishes chat.waiting_changed at once.
   */
  setWaiting(chatId: string, on: "agent" | "customer" | "internal" | "external", actor: string, note?: string, now: Date = new Date()) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const tag = reminderTagPattern(this.ctx.scenarios.reminders.tag);
      const msgs = messagesOf(this.ctx.db, chatId);
      const auto = computeWait(chat, msgs, tag, null);
      if (!auto.waitingOn) throw new HttpError(409, "Nothing has been said in this chat yet");
      const dependency = on === "internal" || on === "external";
      const cleared = !dependency && on === auto.waitingOn;
      const setNote = dependency ? dependencyNote(this.ctx, on, note) : null;
      patchState(this.ctx.db, chatId, { waitSet: cleared ? null : { on, at: now.toISOString(), by: chat.agentId ?? actor, ...(setNote ? { note: setNote } : {}) } });
      const next = this.mustChat(chatId);
      const wait = computeWait(next, msgs, tag, stateOf(next).waitSet);
      this.audit(actor, "chat.waiting_set", chatId, { waitingOn: on, automatic: auto.waitingOn, cleared, note: setNote });
      const waitLevel = waitLevelFor(wait, now, readChatTiming(this.ctx), readPacingSettings(this.ctx));
      this.ctx.bus.publish({ type: "chat.waiting_changed", chatId, waitingOn: wait.waitingOn, waitLevel });
      return SetWaitingResponse.parse({ chatId, waitingOn: wait.waitingOn, waitingSince: wait.waitingSince, setAt: wait.setAt, waitingSource: wait.source, waitingNote: wait.note });
    });
  }

  /** Simulator only: the simulated customer says they did not follow, once, after an agent message that used one of the scenario's hard terms. Changes nothing. */
  articulatorTurn(chatId: string) {
    const chat = this.mustChat(chatId);
    const pending = stateOf(chat).articulator.pendingConfusion;
    const confusion = scenarioOf(this.ctx, chat)?.articulator?.confusion;
    if (!pending || !confusion || !chat.agentId || chat.section === "ended") return { action: "none" as const };
    return { action: "confused" as const, text: confusion.reply };
  }

  // ---------- open case ----------

  /**
   * POST /v1/chats/:id/case: opens, reopens or attaches to the case Airis recommends, with the ticket logic Close Chat uses.
   * The action must match the Case Check. Idempotent per chat: the opened case is kept in the chat state and Close Chat reuses it.
   */
  openCase(chatId: string, action: "new" | "reopen" | "follow_up", actor: string) {
    return this.lock(chatId, async () => {
      const chat = this.live(chatId);
      const sc = scenarioOf(this.ctx, chat);
      const check = await caseCheckOf(this.ctx, chat);
      if (check.action !== action) throw new HttpError(409, `Airis recommends "${check.action}" for this chat, not "${action}"`);
      const existing = stateOf(chat).openedCase;
      const view = (c: { ticketId: string; action: typeof action; linkedTicket: string | null }, alreadyOpen: boolean) =>
        OpenCaseResponse.parse({ chatId, caseAction: c.action, ticketId: c.ticketId, ticketStatus: ticketStatusOf(this.ctx, c.ticketId) ?? "open", linkedTicket: c.linkedTicket, linkedTicketStatus: ticketStatusOf(this.ctx, c.linkedTicket), alreadyOpen });
      if (existing) return view(existing, true);
      const draft = sc ? parseTicketDraft(sc) : null;
      const { ticketId, linkedTicket } = applyCaseAction(this.ctx, { customerId: chat.customerId, agentId: chat.agentId }, check, draft, action === "follow_up" ? "unchanged" : "open", new Date().toISOString());
      const opened = { ticketId, action, linkedTicket };
      patchState(this.ctx.db, chatId, { openedCase: opened });
      this.audit(actor, "case.opened", chatId, { action, ticketId, linkedTicket });
      this.ctx.bus.publish({ type: "airis.updated", chatId });
      return view(opened, false);
    });
  }

  // ---------- playbook (Gold Cases) ----------

  /**
   * POST /v1/chats/:id/playbook/confirm: the agent confirms an item Daisy cannot verify, or picks the path at a decision point.
   * Stored per playbook version in chats.state: state.playbook["PB-022:v1"][itemId] = { branch, at }. Ids and indexes only, no customer text.
   */
  confirmPlaybookItem(chatId: string, body: { playbookId: string; itemId: string; branch?: number }, actor: string) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const handover = scenarioOf(this.ctx, chat)?.handoverSummary ?? "";
      const run = playbookRun(this.ctx, chat, body.playbookId, handover);
      const item = run.items.find((i) => i.id === body.itemId);
      if (!item) throw new HttpError(404, `Item ${body.itemId} is not in this playbook`);
      if (item.checkSource === "system") throw new HttpError(409, "Daisy checks this from system records");
      let branch: number | null = null;
      if (item.kind === "decision") {
        if (!Number.isInteger(body.branch) || body.branch! < 0 || body.branch! >= item.branches.length) throw new HttpError(400, "Choose one of the paths for this decision");
        branch = body.branch!;
      }
      const key = playbookKey(run.playbookId, run.version);
      const state = stateOf(chat);
      patchState(this.ctx.db, chatId, { playbook: { ...state.playbook, [key]: { ...(state.playbook[key] ?? {}), [item.id]: { branch, at: new Date().toISOString() } } } });
      this.audit(actor, "playbook.item_confirmed", chatId, { chatId, playbookId: run.playbookId, version: run.version, itemId: item.id, branch });
      this.ctx.bus.publish({ type: "airis.updated", chatId });
      const fresh = this.mustChat(chatId);
      return { panel: buildPanel(this.ctx, fresh), run: playbookRun(this.ctx, fresh, body.playbookId, handover) };
    });
  }

  // ---------- reveal ----------

  /** POST /v1/chats/:id/reveal. 403 before verification (of that inquiry); one field at a time; never audits the value. */
  reveal(chatId: string, field: Field, actor: string, inquiry = 1) {
    return this.lock(chatId, () => {
      const chat = this.live(chatId);
      const tag = inquiry >= 2 ? { inquiry } : {};
      const v = viewOf(this.ctx, chat, inquiry);
      if (!v) throw new HttpError(404, `Inquiry ${inquiry} is not in this chat`);
      // Every field needs a passed identity check, whatever the scenario's needsVerify says. A third party also needs the holder's authorisation.
      if (needsAuthorisation(v)) {
        this.audit(actor, "chat.reveal_denied", chatId, { field, reason: "authorisation_required", ...tag });
        throw new HttpError(403, "authorisation_required: the account holder must authorise before this field is revealed");
      }
      if (!v.verified) {
        this.audit(actor, "chat.reveal_denied", chatId, { field, reason: "verify_identity_required", ...tag });
        throw new HttpError(403, "verify_identity_required: verify the customer's identity before revealing this field");
      }
      const c = v.customer;
      const value = field === "name" ? c.nameFull : field === "nric" ? c.nricFull : c.phoneFull;
      const now = Date.now();
      const prev = this.revealed.get(chatId);
      const endedPrevious = prev && prev.until > now ? prev.field : null;
      this.revealed.set(chatId, { field, until: now + REVEAL_TTL_MS });
      const auditId = this.audit(actor, "chat.field_revealed", chatId, { field, ttlSeconds: 3, endedPrevious, customerId: c.id, ...tag });
      return RevealResponse.parse({ field, value, ttlSeconds: 3, auditId });
    });
  }

  // ---------- close, panel ----------

  close(chatId: string, reason: Reason, actor: string) {
    return this.lock(chatId, async () => {
      // A held reply is never lost: it goes out before the chat closes.
      if (stateOf(this.mustChat(chatId)).hold) await this.deliverHold(chatId, new Date(), "close", actor);
      return closeChat(this.ctx, chatId, reason, actor, "agent");
    });
  }

  panel(chatId: string) {
    return buildPanel(this.ctx, this.mustChat(chatId));
  }
}

