import { z } from "zod";

/**
 * The Airis API contract. Every request, response and event is defined here first,
 * then used by the API, the web app, the simulator and the tests.
 * Mirrors the calls shown in the canvas mock-up's API bar (docs/reference/).
 */
export const API_VERSION = "v1";

// ---------- shared ----------
export const Channel = z.enum(["whatsapp", "email", "live_chat", "voice", "facebook", "self_service"]);
export const ChatSection = z.enum(["pulse", "active", "warm", "ended"]);
/** The 9-mood scale of the DAISY sentiment animations, most negative first. See docs/inbox-reminders-moods.md section 1. */
export const EMOTIONS = ["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral", "Reassured", "Satisfied", "Pleased", "Happy"] as const;
export const Emotion = z.enum(EMOTIONS);
export type Emotion = z.infer<typeof Emotion>;
export const CaseAction = z.enum(["new", "reopen", "follow_up"]);
/** Status of a ticket in the tickets table. */
export const TicketStatus = z.enum(["open", "resolved", "disputed"]);
export const CheckResult = z.enum(["passed", "blocked"]);
export const EvaluationRoute = z.enum(["distilled_only", "reference_model", "human_reviewer"]);
export const Risk = z.enum(["low", "high"]);

// ---------- requests ----------
/** agentId (Gold Cases): sign in as another seeded demo person; defaults to "chiew". 404 for an unknown id. */
export const DemoSignIn = z.object({ mode: z.enum(["simulator", "production"]), email: z.string().email().optional(), agentId: z.string().min(1).optional() });
export const SetAgentStatus = z.object({ status: z.enum(["available", "offline"]) });
/** The two worlds a session can serve. Simulator mode is the scripted Kirana Mobile telco demo; Live is the Sutera Pay e-wallet with AI customers. */
export const World = z.enum(["telco", "ewallet"]);
export type World = z.infer<typeof World>;
/** POST /v1/auth/live (docs/live-ewallet.md section 1). The password is never stored, audited, logged or returned. */
/** GET /v1/auth/session: whether the caller's session token is still known. Sessions live in the API's memory, so a restart ends them all. */
export const SessionStatus = z.object({ active: z.boolean() });
/** POST /v1/auth/sign-out: ends the caller's session (unknown tokens too) and clears the cookie. */
export const SignOutResponse = z.object({ ok: z.literal(true) });
export const LiveSignIn = z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(500) });

/** Same shape as a WhatsApp Cloud API message webhook, reduced to what the demo uses. */
export const WhatsAppWebhook = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string() }) })),
            messages: z.array(z.object({ id: z.string(), from: z.string(), timestamp: z.string(), type: z.literal("text"), text: z.object({ body: z.string() }) })),
          }),
        }),
      ),
    }),
  ),
});

/** inquiry: the inquiry (2 and up) the action is for; omitted or 1 is the chat's own account. See docs/multi-inquiry.md. */
export const ChatAction = z.object({ type: z.enum(["pulse_check", "verify_identity", "request_authorisation"]), auto: z.boolean().optional(), inquiry: z.number().int().min(1).max(20).optional() });
/** sendAnyway: send a greeting-only reply in warn mode (refused in block mode). See docs/reply-consolidation.md section 3. */
/** skipNextStep: Send Anyway on a reply the No Next Step rule stopped (docs/next-step-audit-trail.md section 1). The agent stays accountable: it is audited chat.next_step_overridden. */
export const SendMessage = z.object({ text: z.string().min(1).max(4000), useRewrite: z.boolean().optional(), sendAnyway: z.boolean().optional(), skipNextStep: z.boolean().optional(), articulated: z.lazy(() => ArticulatedSend).optional() });
export const RevealField = z.object({ field: z.enum(["name", "nric", "phone"]), /** Which inquiry's customer to reveal. Default 1. */ inquiry: z.number().int().min(1).max(20).optional() });
/** no_response: the customer did not reply after the reminders (Airis closes it), or the agent chose No Response. */
export const CloseChat = z.object({ reason: z.enum(["resolved", "pending_technician", "pending_delivery", "abuse_policy", "no_response"]) });
export const ReviewOutcome = z.object({ outcome: z.enum(["upheld", "overridden"]), reason: z.string().optional() });

// ---------- responses ----------
export const MessageCheck = z.object({ result: CheckResult, reason: z.string().optional(), rewrite: z.string().optional() });
export const RevealResponse = z.object({ field: RevealField.shape.field, value: z.string(), ttlSeconds: z.literal(3), auditId: z.string() });
export const CaseCheck = z.object({ action: CaseAction, linkedTicket: z.string().optional(), reasons: z.array(z.string()), confidence: z.number().min(0).max(1) });
export const AiCall = z.object({
  provider: z.enum(["mock", "openai", "anthropic"]),
  model: z.string(),
  confidence: z.number().min(0).max(1),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  costRm: z.number().nonnegative(),
  route: EvaluationRoute,
});

// ---------- events (SSE: GET /v1/events) ----------
export const Event = z.discriminatedUnion("type", [
  // world is set for the Live (ewallet) status; the Simulator status carries none, as before.
  z.object({ type: z.literal("agent.status_changed"), agentId: z.string(), status: SetAgentStatus.shape.status, at: z.string(), world: World.optional() }),
  z.object({ type: z.literal("chat.assigned"), chatId: z.string(), agentId: z.string(), section: ChatSection }),
  z.object({ type: z.literal("message.received"), chatId: z.string(), from: z.enum(["customer", "agent", "airis"]), text: z.string() }),
  z.object({ type: z.literal("airis.pulse_sent"), chatId: z.string() }),
  z.object({ type: z.literal("airis.verified"), chatId: z.string(), passed: z.number(), of: z.number(), inquiry: z.number().int().optional() }),
  z.object({ type: z.literal("airis.check"), chatId: z.string(), check: MessageCheck }),
  z.object({ type: z.literal("airis.abuse_warning"), chatId: z.string(), number: z.union([z.literal(1), z.literal(2)]) }),
  z.object({ type: z.literal("airis.supervisor_alerted"), chatId: z.string(), reason: z.string() }),
  z.object({ type: z.literal("airis.updated"), chatId: z.string(), emotion: Emotion.optional(), caseCheck: CaseCheck.optional() }),
  z.object({ type: z.literal("chat.closed"), chatId: z.string(), reason: CloseChat.shape.reason, incidentId: z.string().optional() }),
  z.object({ type: z.literal("survey.sent"), surveyId: z.string(), ticketId: z.string(), world: World.optional() }),
  z.object({ type: z.literal("survey.replied"), surveyId: z.string(), score: z.number() }),
  z.object({ type: z.literal("evaluation.created"), evaluationId: z.string(), route: EvaluationRoute }),
  z.object({ type: z.literal("review.completed"), reviewId: z.string(), outcome: ReviewOutcome.shape.outcome }),
  // Added in Phase 5 and 6 (new members only; nothing above changed). Payload schemas live in the Phase 5 and 6 block below.
  z.object({ type: z.literal("survey.held"), surveyId: z.string(), ticketId: z.string(), reason: z.string() }),
  z.object({ type: z.literal("survey.mailbox_read"), read: z.number().int().nonnegative(), insights: z.number().int().nonnegative(), evaluations: z.number().int().nonnegative(), world: World.optional() }),
  z.object({ type: z.literal("insight.created"), surveyId: z.string(), score: z.number().int().min(1).max(5), sentiment: z.enum(["Positive", "Mixed", "Neutral", "Negative"]), evaluationId: z.string().nullable() }),
  z.object({ type: z.literal("evaluation.approved"), evaluationId: z.string(), approver: z.string(), auditId: z.string() }),
  // Added for Gold Cases and Playbooks: live guidance changed (approve, withdraw, suspend). Open Workbenches refetch the Airis panel.
  z.object({ type: z.literal("guidance.updated"), kind: z.enum(["gold_case", "playbook"]), id: z.string(), reason: z.enum(["approved", "withdrawn", "suspended", "stp_flagged"]) }),
  // Added for inbox waiting filters and reminders (docs/inbox-reminders-moods.md). Open inboxes refetch GET /v1/chats on either.
  z.object({ type: z.literal("chat.reminder_sent"), chatId: z.string(), number: z.number().int().min(1).max(3), of: z.number().int().min(1).max(3) }),
  /** Published by the scheduler when a chat's waitingOn or waitLevel changes, so the inbox never computes it. */
  z.object({ type: z.literal("chat.waiting_changed"), chatId: z.string(), waitingOn: z.enum(["agent", "customer"]).nullable(), waitLevel: z.enum(["ok", "overdue", "critical"]).nullable() }),
  // Reply consolidation: the hold changed (added, merged, delivered, cancelled). The open chat refetches ChatDetail.
  z.object({ type: z.literal("reply.hold_changed"), chatId: z.string(), status: z.enum(["held", "delivered", "cancelled"]) }),
]);
export type Event = z.infer<typeof Event>;

// ---------- Phase 2 responses ----------
export const ApiError = z.object({ error: z.string() });
export const Health = z.object({ ok: z.literal(true), service: z.string(), version: z.string() });
export const Meta = z.object({
  version: z.string(),
  dataMode: z.literal("simulated"),
  liveProductionEnabled: z.boolean(),
  /** The provider in use: mock, openai or anthropic. */
  aiProvider: z.string(),
  /** Phase 7: what AI_PROVIDER asked for, whether it is ready (key present), and a note when it fell back to mock. Never holds key material. */
  aiProviderRequested: z.string().optional(),
  aiProviderReady: z.boolean().optional(),
  aiProviderNote: z.string().optional(),
  /** Phase 7: free-text mode (FREE_TEXT_MODE=true): typed replies are checked as written and the model plays the customer. */
  freeTextMode: z.boolean().optional(),
  /** Live mode (docs/live-ewallet.md section 4): the provider that serves AI customers and every AI task of the e-wallet chats. */
  liveAi: z.object({ requested: z.string(), active: z.string(), ready: z.boolean() }).optional(),
});

/** POST /v1/simulator/customer-turn (free-text mode only). The simulator asks what the customer says next; the model key never leaves the API. */
export const CustomerTurnRequest = z.object({ chatId: z.string().min(1) });
/** For an e-wallet (Live) chat the answer also carries what the simulator needs to post the line through the webhook. Fictional values only. */
export const CustomerTurnResponse = z.object({ text: z.string().min(1).max(1000), from: z.string().optional(), name: z.string().optional(), pace: z.enum(["fast", "normal", "slow"]).optional() });
/**
 * POST /v1/simulator/survey-reply (Live only). The simulator asks what a Live customer writes back to Caira's survey email and sends it by email to Mailpit.
 * The model runs on the API side; the answer holds fictional values only (a synthetic address, the customer's own words, the score first).
 */
export const SurveyReplyRequest = z.object({ surveyId: z.string().min(1) });
export const SurveyReplyResponse = z.object({
  /** Caira's Live survey address. */
  to: z.string(),
  /** The customer's synthetic address. */
  from: z.string(),
  subject: z.string(),
  /** Starts with the score, 1 to 5. */
  text: z.string().min(1).max(1200),
  /** The Message-ID of the survey email being answered. */
  inReplyTo: z.string(),
  score: z.number().int().min(1).max(5),
  /** model: the Live provider wrote it; fallback: live-ewallet.yaml (the Mock provider, a failure or a spent budget). */
  source: z.enum(["model", "fallback"]),
});
export type SurveyReplyResponse = z.infer<typeof SurveyReplyResponse>;
/** POST /v1/simulator/live/next: the API created a Live customer and chat; the simulator posts the opener through the WhatsApp webhook. 204 when none is due. */
export const LiveNextResponse = z.object({ chatId: z.string(), opener: z.string().min(1).max(1000), from: z.string(), name: z.string(), pace: z.enum(["fast", "normal", "slow"]) });

/** POST /v1/simulator/live/chase: a Live customer the agent has left waiting writes again; the simulator posts the text through the webhook. 204 when none is due. */
export const LiveChaseResponse = z.object({ chatId: z.string(), text: z.string().min(1).max(1000), from: z.string(), name: z.string(), number: z.number().int().min(1), queued: z.boolean() });

/** POST /v1/auth/demo. The token authorises GET /v1/events (?token= or the airis_session cookie). */
export const Session = z.object({
  token: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  mode: DemoSignIn.shape.mode,
  /** telco for Simulator sessions, ewallet for Live sessions. */
  world: World.default("telco"),
  expiresAt: z.string(),
  /** Gold Cases: the signed-in person's role label, team and permissions. Optional so older clients still parse. */
  role: z.string().optional(),
  team: z.string().optional(),
  permissions: z.array(z.enum(["gold_case.submit", "gold_case.review"])).default([]),
});

/** POST /v1/agents/{id}/status */
export const AgentStatusResponse = z.object({
  agentId: z.string(),
  status: SetAgentStatus.shape.status,
  statusSince: z.string(),
  maxSlots: z.number().int(),
  assignedChatIds: z.array(z.string()),
});

/** GET /v1/agents/{id}. usedSlots counts the agent's chats that are not ended, the same rule assignment uses. */
export const AgentView = z.object({
  id: z.string(),
  name: z.string(),
  team: z.string(),
  status: SetAgentStatus.shape.status,
  statusSince: z.string(),
  maxSlots: z.number().int(),
  usedSlots: z.number().int().nonnegative(),
});

/** POST /v1/channels/whatsapp/webhook */
export const WebhookResponse = z.object({
  accepted: z.number().int().nonnegative(),
  results: z.array(z.object({ messageId: z.string(), chatId: z.string(), duplicate: z.boolean(), assignedTo: z.string().nullable() })),
});

// ---------- Multiple inquiries and Find an Account (docs/multi-inquiry.md section 3) ----------
export const SearchType = z.enum(["any", "phone", "account_no", "nric", "passport", "email", "ticket"]);
export type SearchType = z.infer<typeof SearchType>;
export const DetectedType = z.enum(["phone", "account_no", "nric", "passport", "email", "ticket", "unknown"]);
export const InquiryRelation = z.enum(["primary", "same_owner", "third_party"]);
export const InquiryAuthorisation = z.enum(["not_needed", "requested", "granted"]);

/** One inquiry of a chat: one account plus one topic. Masked values only. Inquiry 1 is the chat's own customer account. */
export const Inquiry = z.object({
  number: z.number().int().min(1),
  topic: z.string(),
  accountName: z.string(),
  accountNoMasked: z.string(),
  nameMasked: z.string(),
  nricMasked: z.string(),
  phoneMasked: z.string(),
  relation: InquiryRelation,
  verified: z.boolean(),
  verifyPassed: z.number().int().min(0).max(3),
  of: z.literal(3),
  verifyRequested: z.boolean(),
  authorisation: InquiryAuthorisation,
  sourceMessageId: z.string().nullable(),
});
export type Inquiry = z.infer<typeof Inquiry>;

export const ChatMessage = z.object({
  id: z.string(),
  sender: z.enum(["customer", "agent", "airis"]),
  text: z.string(),
  tag: z.string().nullable(),
  sentAt: z.string(),
  /** Workbench Option 1: set on a customer message that answers an identity check, e.g. "Date of birth". The text stays a placeholder; answers never reach the browser. */
  verificationCheck: z.string().nullable().optional(),
  /** The inquiry this message belongs to; null means the chat in general. */
  inquiry: z.number().int().nullable().default(null),
  /** A customer message that names a phone, account number, NRIC, passport, email or ticket no inquiry of this chat holds yet. query is the customer's own text. Computed by the API. */
  accountHint: z.object({ query: z.string(), type: DetectedType.exclude(["unknown"]) }).nullable().default(null),
  /** Articulator AI: on an agent message, whether the customer's next reply showed they followed it. Computed by the API. */
  readerVerdict: z.lazy(() => ReaderVerdict).nullable().default(null),
  /** Articulator AI: on a customer message that shows confusion, the hint under it. Computed by the API. */
  articulatorHint: z.lazy(() => ArticulatorHint).nullable().default(null),
  /**
   * Whether the customer saw this message: the customer's own, every agent message, and Airis messages to the customer (greeting,
   * reminders, warnings). False only for an Airis note written for the agent. The transcript puts company-side messages on the right.
   */
  customerFacing: z.boolean().default(true),
});

/** One inbox row. Customer fields are masked; full values only leave through POST /v1/chats/{id}/reveal. */
export const ChatSummary = z.object({
  id: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  channel: Channel,
  agentId: z.string().nullable(),
  section: ChatSection,
  emotion: Emotion.nullable(),
  queued: z.boolean(),
  unread: z.number().int().nonnegative(),
  lastMessage: z.object({ sender: ChatMessage.shape.sender, text: z.string(), sentAt: z.string() }).nullable(),
  createdAt: z.string(),
  // ---- Inbox waiting filters and reminders (docs/inbox-reminders-moods.md section 2). All computed by the API. ----
  /** agent: the customer wrote last. customer: the agent or Airis wrote last. null: ended or not assigned. */
  waitingOn: z.enum(["agent", "customer"]).nullable().default(null),
  /** Time of the message that started the current wait. */
  waitingSince: z.string().nullable().default(null),
  /** Time of the customer's last message; the inbox sorts Waiting on Agent by this, newest first. */
  lastCustomerAt: z.string().nullable().default(null),
  /** The customer's average reply time in this chat, in whole seconds (rounded up, at least 1), over their last 3 replies. A reply is a customer message that follows an agent or Airis-to-customer message. Null until there is one. */
  customerReplySec: z.number().int().nonnegative().nullable().default(null),
  /** Only while waitingOn is agent: ok, overdue (at agentWaitAlertMin), critical (at twice that). Otherwise null. */
  waitLevel: z.enum(["ok", "overdue", "critical"]).nullable().default(null),
  /** Only while waitingOn is customer and reminders are on. nextAt is the next reminder; closesAt is set once the final reminder is sent. */
  reminders: z.object({ sent: z.number().int().min(0).max(3), of: z.number().int().min(0).max(3), nextAt: z.string().nullable(), closesAt: z.string().nullable() }).nullable().default(null),
  /** When the agent set whose turn it is (docs/waiting-switch.md). Null while the last-message rule decides. */
  waitingSetAt: z.string().nullable().default(null),
  /** Message Sent and the Send Pause (docs/send-pause.md): Send is off until this time. Null when there is no pause. Computed from the messages. */
  sendPausedUntil: z.string().nullable().default(null),
});
/** notice: a line for the inbox, such as the Live budget being reached. Null otherwise. */
export const ChatList = z.object({ chats: z.array(ChatSummary), notice: z.string().nullable().default(null) });

export const ChatDetail = ChatSummary.extend({
  verified: z.boolean(),
  customer: z.object({ id: z.string(), nameMasked: z.string(), nricMasked: z.string(), phoneMasked: z.string(), account: z.string() }),
  messages: z.array(ChatMessage),
  /** Demo control (Simulator mode): while true the simulator sends no customer replies for this chat. */
  customerQuiet: z.boolean().default(false),
  /** Inquiry 1 first, then the ones the agent added. */
  inquiries: z.array(Inquiry).default([]),
  /** The selected inquiry (default 1). */
  activeInquiry: z.number().int().min(1).default(1),
  /** The chat's scenario has a Customer Asks About Another Account line, so the presenter control can run. */
  anotherAccountDemo: z.boolean().default(false),
  /** Reply consolidation: the agent's held reply, if any. */
  hold: z.lazy(() => HeldReply).nullable().default(null),
  /** Reply consolidation is on for this chat's queue. */
  consolidationOn: z.boolean().default(false),
  /** Articulator AI: the scenario's presenter draft (the control "Agent Types a Technical Reply (Demo)" puts it in the reply box), or null. */
  articulatorDemoDraft: z.string().nullable().default(null),
  /** No Next Step: the presenter's incomplete reply for the current step (menu item Agent Types an Incomplete Reply (Demo)). Null when the step has none or the setting is off. */
  nextStepDemoDraft: z.string().nullable().default(null),
});

/** POST /v1/chats/{id}/messages. message is null when Airis blocked the draft. */
// ---------- Reply consolidation: shapes used by sending (docs/reply-consolidation.md sections 2 and 3) ----------
export const ReplyRule = z.enum(["greeting_only", "waiting_note", "hold", "merge", "exception_link", "exception_document", "exception_payment", "exception_legal", "exception_topic_change"]);
export const InterventionKind = z.enum(["greeting_warned", "greeting_blocked", "greeting_sent_anyway", "held", "merged", "merged_sent", "sent_after_hold", "exception_sent", "hold_cancelled", "waiting_note_replaced"]);
export const ExceptionKind = z.enum(["link", "document", "payment", "legal", "topic_change"]);
/** A reply waiting in the chat's hold. dueAt moves on each new part; it never passes capAt (first part + 60 s). */
export const HeldReply = z.object({
  parts: z.array(z.object({ text: z.string(), at: z.string(), kind: z.enum(["reply", "waiting_note"]) })),
  /** What the customer will receive: parts joined, pure waiting notes dropped once a later part arrives. */
  mergedText: z.string(),
  dueAt: z.string(),
  capAt: z.string(),
  reason: z.enum(["hold", "waiting_note"]),
});
export type HeldReply = z.infer<typeof HeldReply>;
/**
 * What happened to a send after the Airis message check passed.
 * sent: delivered now (queue off, or an exception). held: in the hold (see hold). greeting_warning / greeting_blocked: nothing sent.
 * debounced: the same text again within the debounce time; nothing changed and no model call was made.
 */
export const ConsolidationOutcome = z.object({
  status: z.enum(["sent", "held", "greeting_warning", "greeting_blocked", "debounced"]),
  rule: ReplyRule.nullable(),
  /** Title Case heading and sentence-case text for the composer notice, from whatsapp-cost.yaml. */
  title: z.string().nullable(),
  text: z.string().nullable(),
  hold: HeldReply.nullable(),
  /** Messages delivered by this call (an exception can flush the hold first, then send itself). */
  delivered: z.array(z.lazy(() => ChatMessage)),
});
export type ConsolidationOutcome = z.infer<typeof ConsolidationOutcome>;
/**
 * No Next Step (docs/next-step-audit-trail.md section 1): the rules-only check that a reply says what happens next.
 * text already has the customer's masked first name filled in. canFindDetails: the current step has verified details to add.
 */
export const NextStepFlag = z.object({
  title: z.string(),
  text: z.string(),
  rule: z.object({ id: z.string(), version: z.number().int(), label: z.string() }),
  canFindDetails: z.boolean(),
  /** The small line under the text, for example "Next Step Rule v1 · Rules only, no AI cost". */
  caption: z.string(),
});
export type NextStepFlag = z.infer<typeof NextStepFlag>;
/** POST /v1/chats/{id}/next-step/details: simulated case data from the scenario (not a masked field). insert is the sentence Add to Reply appends. */
export const NextStepDetails = z.object({ label: z.string(), text: z.string(), source: z.string(), insert: z.string() });
export type NextStepDetails = z.infer<typeof NextStepDetails>;

/** Returned by the draft check: advice only, nothing is sent. */
export const DraftAdvisories = z.object({
  greetingOnly: z.object({ mode: z.enum(["warn", "block"]), title: z.string(), text: z.string() }).nullable(),
  waitingNote: z.object({ title: z.string(), text: z.string() }).nullable(),
  /** FR5: questions this step still needs that the draft does not ask. Empty when the draft asks none of them. */
  bundledQuestions: z.object({ title: z.string(), missing: z.array(z.string()) }).nullable(),
  /** FR6: this draft will go out on its own, not merged. */
  exception: z.object({ kind: ExceptionKind, label: z.string() }).nullable(),
  /** LM4: true when this check reused a cached result (no model call). */
  cacheHit: z.boolean(),
});
export type DraftAdvisories = z.infer<typeof DraftAdvisories>;
/**
 * POST /v1/chats/{id}/messages/advise (body: CheckDraft): the rule-based advice for the composer while the agent types.
 * Never calls a model (LM4: typing must not cost tokens). advisories: reply consolidation. articulator: the Articulator AI strip,
 * from the rules alone (null when the chat has no reader); the first time a draft is flagged it audits articulator.draft_flagged.
 * The full check stays POST .../messages/check.
 */
export const AdviseDraftResponse = z.object({ chatId: z.string(), text: z.string(), advisories: z.lazy(() => DraftAdvisories), articulator: z.lazy(() => ArticulatorCheck).nullable().default(null), /** No Next Step: only for a draft of at least 40 characters. */ nextStep: NextStepFlag.nullable().default(null) });

/** consolidation is null only when the Airis message check blocked the draft. */
/** nextStep is set when the No Next Step rule stopped the reply: message is null and nothing was sent. */
export const SendMessageResponse = z.object({ message: ChatMessage.nullable(), check: MessageCheck, consolidation: ConsolidationOutcome.nullable().default(null), nextStep: NextStepFlag.nullable().default(null) });

/** GET /v1/customers/{id}/journey */
export const Journey = z.object({
  customerId: z.string(),
  headline: z.string().nullable(),
  /** Oldest first. ticketStatus comes from the tickets table (Workbench Option 1). */
  contacts: z.array(z.object({ id: z.string(), date: z.string(), channel: z.string(), summary: z.string(), ticketId: z.string().nullable(), ticketStatus: TicketStatus.nullable().optional() })),
  today: z.object({ chatId: z.string(), channel: Channel, startedAt: z.string(), summary: z.string().nullable() }).nullable(),
  caseCheck: CaseCheck.extend({ verdict: z.string(), tone: z.string(), linkedTicketStatus: TicketStatus.nullable().optional() }).nullable(),
  /** Workbench Option 1: counted from the contact records, not the scenario headline. contacts and channels include today's chat, so they match the list shown; channels count by family (WhatsApp self-service and WhatsApp are one); days runs from the first prior contact to the demo's today. */
  summary: z.object({ contacts: z.number().int().nonnegative(), channels: z.number().int().nonnegative(), days: z.number().int().nonnegative() }).optional(),
});
export type Journey = z.infer<typeof Journey>;

// ---------- Phase 3 and 4 shared shapes (fixed before both phases start) ----------

/** GET /v1/settings and PUT /v1/settings (administrator; audited). Blinking is only for very critical items. */
export const DisplaySettings = z.object({
  blinkEnabled: z.boolean(),
  /** Workbench Option 1: raw API activity (the API bar) is hidden from the agent view unless an administrator turns this on. */
  apiActivityVisible: z.boolean().default(false),
  /** Inbox: the turn arrows beside each customer name move to show whose turn it is. Off: they stay still. */
  turnArrowsAnimated: z.boolean().default(true),
  /** No Next Step: Airis asks for the next step before a reply goes out (rules only, no AI cost). Default true; NEXT_STEP_CHECK=off makes the default false. */
  nextStepCheck: z.boolean().default(true),
});
/** PUT /v1/settings body: change any of the settings. */
export const DisplaySettingsUpdate = z.object({ blinkEnabled: z.boolean().optional(), apiActivityVisible: z.boolean().optional(), turnArrowsAnimated: z.boolean().optional(), nextStepCheck: z.boolean().optional() });
export type DisplaySettings = z.infer<typeof DisplaySettings>;

/**
 * GET and PUT /v1/settings/chat-timing (administrator; each changed key writes audit settings.updated).
 * Minutes accept halves. demoSpeed: for chats set to Customer Goes Quiet, one setting minute passes in 10 seconds.
 * CHAT_REMINDERS=off makes remindersEnabled default to false (e2e stacks and unit tests).
 */
const settingMinutes = z.number().min(0.5).max(60).multipleOf(0.5);
export const ChatTimingSettings = z.object({
  remindersEnabled: z.boolean(),
  firstReminderAfterMin: settingMinutes,
  reminderCount: z.number().int().min(0).max(3),
  betweenRemindersMin: settingMinutes,
  closeAfterFinalMin: settingMinutes,
  agentWaitAlertMin: settingMinutes,
  demoSpeed: z.boolean(),
  /** Whole seconds Send stays off after a reply goes out, or until the customer replies. 0 switches the pause off. SEND_PAUSE=off makes the default 0. */
  sendPauseSec: z.number().int().min(0).max(120),
});
export type ChatTimingSettings = z.infer<typeof ChatTimingSettings>;
export const ChatTimingSettingsUpdate = ChatTimingSettings.partial();
export const CHAT_TIMING_DEFAULTS: ChatTimingSettings = { remindersEnabled: true, firstReminderAfterMin: 3, reminderCount: 2, betweenRemindersMin: 3, closeAfterFinalMin: 2, agentWaitAlertMin: 2, demoSpeed: true, sendPauseSec: 30 };

/** 409 body of POST /v1/chats/{id}/messages during the send pause. Nothing is written. */
export const SendPausedError = z.object({ code: z.literal("send_paused"), message: z.string(), pausedUntil: z.string() });
export type SendPausedError = z.infer<typeof SendPausedError>;

/** POST /v1/simulator/chats/{id}/quiet (Simulator mode only; 403 in Live Production; audited simulator.customer_quiet). */
export const SimulatorQuiet = z.object({ quiet: z.boolean() });
export const SimulatorQuietResponse = z.object({ chatId: z.string(), quiet: z.boolean() });

/** POST /v1/chats/{id}/accounts/search. The query is never stored or audited. */
export const AccountSearch = z.object({ query: z.string().trim().min(3).max(64), type: SearchType, messageId: z.string().optional() });
export const AccountMatch = z.object({
  /** Opaque, valid for 10 minutes, only from a search. */
  ref: z.string(),
  accountName: z.string(),
  accountNoMasked: z.string(),
  phoneMasked: z.string(),
  nameMasked: z.string(),
  relation: z.enum(["same_owner", "third_party", "in_this_chat"]),
  inquiryNumber: z.number().int().nullable(),
  /** A topic name from the topic keywords, applied to the message's text (else the latest customer message). */
  suggestedTopic: z.string().nullable(),
});
/** topics: the topic names the agent can choose for a new inquiry, in order (from accounts.yaml). */
export const AccountSearchResponse = z.object({ type: SearchType, detectedType: DetectedType, matches: z.array(AccountMatch).max(5), topics: z.array(z.string()).min(1) });
/** POST /v1/chats/{id}/inquiries: adds the next inquiry, makes it active and returns ChatDetail. */
export const AddInquiry = z.object({ ref: z.string().min(1), topic: z.string().min(1), messageId: z.string().optional() });
/** POST /v1/chats/{id}/inquiries/active: selects the inquiry and returns the AirisPanel. */
export const SelectInquiry = z.object({ number: z.number().int().min(1).max(20) });

/** POST /v1/simulator/chats/{id}/another-account (Simulator mode only; 403 in Live Production): the simulated customer asks about another account. */
export const SimulatorAnotherAccountResponse = z.object({ chatId: z.string(), messageId: z.string() });
/** GET /v1/simulator/chats/{id}/inquiry-turn: what the simulated customer does next for an added inquiry. Tokens only. */
export const SimulatorInquiryTurn = z.discriminatedUnion("action", [
  z.object({ action: z.literal("answer"), inquiry: z.number().int(), text: z.string() }),
  z.object({ action: z.literal("authorise"), inquiry: z.number().int() }),
  z.object({ action: z.literal("none") }),
]);
/** POST /v1/simulator/chats/{id}/inquiries/{number}/authorise: the simulated account holder approves. */
export const SimulatorAuthoriseResponse = z.object({ chatId: z.string(), number: z.number().int(), authorisation: z.literal("granted") });

/** POST /v1/chats/{id}/interventions */
export const Intervention = z.object({ type: z.literal("abuse_warning"), number: z.union([z.literal(1), z.literal(2)]) });

/**
 * GET /v1/chats/{id}/airis: everything the Airis column shows for one chat at its current step.
 * The web app renders this as-is and refetches it on any SSE event for the chat. No logic in React.
 */
export const AirisPanel = z.object({
  chatId: z.string(),
  step: z.number().int().nonnegative(),
  handover: z
    .object({
      path: z.string(),
      summary: z.string(),
      intent: z.string(),
      language: z.string(),
      /** Reply consolidation FR1 (from the scenario YAML): the customer's open tickets and a one-line summary of the last conversation. */
      openTickets: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() })).default([]),
      lastConversation: z.string().nullable().default(null),
    })
    .nullable(),
  emotion: Emotion.nullable(),
  /** Title Case label of the next agent action, e.g. "Verify Identity", "Use Suggested Reply", "Send", "Use Rewrite", "Close Chat". */
  nextAgentAction: z.string().nullable(),
  /** Text the composer is pre-filled with for the next agent message. */
  agentDraft: z.string().nullable(),
  task: z.object({ title: z.string(), detail: z.string() }).nullable(),
  verification: z.object({ required: z.boolean(), passed: z.number().int(), of: z.number().int(), verified: z.boolean() }),
  suggestedReply: z.string().nullable(),
  block: z.object({ original: z.string(), reason: z.string(), rewrite: z.string() }).nullable(),
  scenario: z.object({ name: z.string(), confidence: z.number().min(0).max(1) }).nullable(),
  abuse: z.object({ title: z.string(), status: z.string(), detail: z.string(), warnings: z.number().int(), incidentId: z.string().nullable() }).nullable(),
  /** Agent support card text (shown to the agent only). */
  support: z.string().nullable(),
  ticketDraft: z.string().nullable(),
  closed: z
    .object({ label: z.string(), reason: CloseChat.shape.reason, caseAction: CaseAction.nullable(), ticketId: z.string().nullable(), linkedTicket: z.string().nullable(), incidentId: z.string().nullable() })
    .nullable(),
  surveyOnClose: z.object({ status: z.string(), tone: z.string(), explanation: z.string() }).nullable(),
  /** Added in Phase 4 (optional): the close reason the scenario's ticket draft names, so Close Chat can pre-select it. */
  suggestedCloseReason: CloseChat.shape.reason.nullable().optional(),
  /** Workbench Option 1: the case opened for this chat through POST /v1/chats/{id}/case, if any. Closing reuses it. */
  openedCase: z.object({ ticketId: z.string(), action: CaseAction, status: TicketStatus }).nullable().optional(),
  /** Proactive playbook guidance: the Agent Brief at the top of the Airis column. See AgentBrief below. */
  brief: z.lazy(() => AgentBrief).nullable().optional(),
  /** Articulator AI: "How Mei Ling Reads", the card at the top of the Airis column. Null for a chat with no scenario. */
  reader: z.lazy(() => ReaderProfile).nullable().default(null),
  /** The selected inquiry's card while an added inquiry (2 and up) is active; null while inquiry 1 is active. */
  inquiry: z
    .object({
      number: z.number().int().min(2),
      /** For example "Inquiry 2 · Verify First", "Inquiry 3 · Authorisation First", "Inquiry 2 · Verified". */
      title: z.string(),
      topic: z.string(),
      accountName: z.string(),
      relation: InquiryRelation,
      steps: z.array(z.object({ id: z.enum(["authorisation", "checks"]), label: z.string(), done: z.boolean() })),
      passed: z.number().int().min(0).max(3),
      of: z.literal(3),
      verified: z.boolean(),
      authorisation: InquiryAuthorisation,
      nextAction: z.enum(["request_authorisation", "verify_identity"]).nullable(),
    })
    .nullable()
    .default(null),
});
export type AirisPanel = z.infer<typeof AirisPanel>;

/** POST /v1/chats/{id}/actions and POST /v1/chats/{id}/interventions return the updated panel. */
export const ChatActionResponse = z.object({ chatId: z.string(), panel: AirisPanel });

/** POST /v1/chats/{id}/close */
export const CloseChatResponse = z.object({
  chatId: z.string(),
  caseAction: CaseAction,
  /** null only for a no_response close of a chat with no opened case: no ticket is created. */
  ticketId: z.string().nullable(),
  linkedTicket: z.string().nullable(),
  incidentId: z.string().nullable(),
  /** not_sent: a no_response close with no ticket. No survey row is written, so surveyId is null. */
  survey: z.object({ status: z.enum(["sent", "held", "not_sent"]), surveyId: z.string().nullable(), reason: z.string().nullable() }),
  /** Chats that took the freed slot. */
  assignedChatIds: z.array(z.string()),
});

// =====================================================================================
// Phase 5 and 6 shapes: Caira surveys, evaluations, reviews, metrics. Additive only.
// Full route table, events, audit names and builder notes: docs/contracts-phase5-6.md
// =====================================================================================

// ---------- shared enums ----------
export const SurveyStatus = z.enum(["held", "sent", "replied"]);
export const Sentiment = z.enum(["Positive", "Mixed", "Neutral", "Negative"]);
export const EffortLevel = z.enum(["low", "medium", "high"]);
export const EvaluationSource = z.enum(["survey", "post_call", "live"]);
/** Colour key for pastel chips and cards. The web maps tone to colour; the API decides the tone. */
export const Tone = z.enum(["positive", "mixed", "negative", "neutral", "info", "held"]);
export const ReviewStatus = z.enum(["pending", "upheld", "overridden"]);
const Score = z.number().int().min(1).max(5);
const Confidence = z.number().min(0).max(1);

// ---------- Caira: survey insight ----------

/** The `survey_insight` AI task output and the insight card's data: score, sentiment, themes, effort. */
export const SurveyInsight = z.object({
  score: Score,
  sentiment: Sentiment,
  /** Themes in the customer's words, e.g. ["Clear pricing", "Fast resolution"]. */
  themes: z.array(z.string()),
  /** level feeds filters; text is the full line shown on the card, e.g. "Low: one contact, one channel". */
  effort: z.object({ level: EffortLevel, text: z.string() }),
});
export type SurveyInsight = z.infer<typeof SurveyInsight>;

/** A stored insight. tone: score 4 or 5 positive, 3 mixed, 1 or 2 negative. */
export const SurveyInsightRecord = SurveyInsight.extend({ surveyId: z.string(), tone: Tone, createdAt: z.string() });
export type SurveyInsightRecord = z.infer<typeof SurveyInsightRecord>;

// ---------- Evaluations: shared shapes ----------

export const AiUsageRow = z.object({
  id: z.string(),
  task: z.string(),
  provider: AiCall.shape.provider,
  model: z.string(),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  transcriptionMin: z.number().nonnegative(),
  costRm: z.number().nonnegative(),
  at: z.string(),
});
export type AiUsageRow = z.infer<typeof AiUsageRow>;

/** One step of the escalation ladder. confidence is null when that stage produced no score (not reached, or human). */
export const EvaluationStage = z.object({
  stage: z.enum(["distilled", "reference", "human"]),
  model: z.string().nullable(),
  confidence: Confidence.nullable(),
  threshold: Confidence,
  outcome: z.enum(["accepted", "below_threshold", "not_reached", "pending", "upheld", "overridden"]),
});
export type EvaluationStage = z.infer<typeof EvaluationStage>;

/**
 * Human approval of a recommendation. required is true for risk "high".
 * blocked is true while required and not yet approved: the recommendation must not be acted on.
 * label is the screen text, e.g. "High Risk · Needs Human Approval", "Approved by Chiew · Logged", "Low Risk · No Approval Needed".
 */
export const ApprovalState = z.object({
  required: z.boolean(),
  status: z.enum(["not_required", "pending", "approved"]),
  blocked: z.boolean(),
  canApprove: z.boolean(),
  approvedBy: z.string().nullable(),
  approvedAt: z.string().nullable(),
  auditId: z.string().nullable(),
  label: z.string(),
  tone: Tone,
});
export type ApprovalState = z.infer<typeof ApprovalState>;

/** Totals for the ai_usage rows of one evaluation, plus the rows. */
export const EvaluationUsage = z.object({
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  transcriptionMin: z.number().nonnegative(),
  costRm: z.number().nonnegative(),
  calls: z.array(AiUsageRow),
});
export type EvaluationUsage = z.infer<typeof EvaluationUsage>;

export const ReviewRecord = z.object({
  id: z.string(),
  evaluationId: z.string(),
  reviewer: z.string(),
  outcome: ReviewOutcome.shape.outcome,
  reason: z.string().nullable(),
  rubricChange: z.string().nullable(),
  knowledgeChange: z.string().nullable(),
  at: z.string(),
});
export type ReviewRecord = z.infer<typeof ReviewRecord>;

/**
 * One evaluation as the Survey and Quality screens show it. The web renders strings as given.
 * evidenceLines are the evidence card lines in order. confidenceLines, auditLines and routeLabel are the card text
 * (e.g. "Distilled model: 0.64, below the 0.80 threshold"; "Escalated to Reference Model").
 */
export const Evaluation = z.object({
  id: z.string(),
  source: EvaluationSource,
  surveyId: z.string().nullable(),
  ticketId: z.string().nullable(),
  chatId: z.string().nullable(),
  customerName: z.string().nullable(),
  agentName: z.string().nullable(),
  channel: z.string(),
  finding: z.string(),
  rationale: z.string(),
  evidenceLines: z.array(z.string()),
  rubricVersion: z.string(),
  /** As stored, e.g. "airis-distilled v1.4, then airis-reference v2.1". */
  modelVersion: z.string(),
  modelVersions: z.array(z.string()),
  /** Confidence of the stage that decided the route. */
  confidence: Confidence,
  threshold: Confidence,
  stages: z.array(EvaluationStage),
  route: EvaluationRoute,
  routeLabel: z.string(),
  confidenceLines: z.array(z.string()),
  auditLines: z.array(z.string()),
  recommendation: z.string().nullable(),
  risk: Risk,
  approval: ApprovalState,
  reviewStatus: z.enum(["not_required", "pending", "upheld", "overridden"]),
  review: ReviewRecord.nullable(),
  aiUsage: EvaluationUsage,
  createdAt: z.string(),
});
export type Evaluation = z.infer<typeof Evaluation>;

// ---------- Caira: POST /v1/surveys ----------

/** POST /v1/surveys */
export const SendSurvey = z.object({
  ticketId: z.string(),
  channel: z.literal("email").default("email"),
  trigger: z.enum(["case_resolved", "manual"]).default("case_resolved"),
});
export type SendSurvey = z.infer<typeof SendSurvey>;

export const SurveyEmail = z.object({
  /** Synthetic address; the mail goes to Mailpit only. */
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  messageId: z.string().nullable(),
});
export type SurveyEmail = z.infer<typeof SurveyEmail>;

/**
 * POST /v1/surveys response. 201 when created, 200 with duplicate true when a survey already exists for the ticket.
 * status "held" when the ticket is open or disputed: no email, heldReason set. 404 ApiError for an unknown ticket.
 */
export const SendSurveyResponse = z.object({
  surveyId: z.string(),
  ticketId: z.string(),
  customerId: z.string(),
  status: z.enum(["sent", "held"]),
  heldReason: z.string().nullable(),
  sentAt: z.string().nullable(),
  email: SurveyEmail.nullable(),
  duplicate: z.boolean(),
  auditId: z.string(),
});
export type SendSurveyResponse = z.infer<typeof SendSurveyResponse>;

// ---------- Caira: GET /v1/surveys (Survey Insights view) ----------

export const SurveyReply = z.object({
  text: z.string(),
  receivedAt: z.string(),
  /** e.g. "Reply received today 10:07 am". */
  receivedLabel: z.string(),
  mailMessageId: z.string().nullable(),
});
export type SurveyReply = z.infer<typeof SurveyReply>;

/** One mailbox row plus its detail. Everything the three columns of the Survey screen need for one survey. */
export const SurveyItem = z.object({
  id: z.string(),
  ticketId: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  firstName: z.string(),
  /** "Today", "2 Dec". */
  dateLabel: z.string(),
  /** e.g. "Roaming activation · WhatsApp". */
  topic: z.string(),
  status: SurveyStatus,
  /** e.g. "Held · Case Open", "Replied · Score 5", "Sent · Awaiting Reply". */
  statusLabel: z.string(),
  statusTone: Tone,
  heldReason: z.string().nullable(),
  sentAt: z.string().nullable(),
  /** e.g. "Sent today 9:52 am, when the case was resolved". */
  sentLabel: z.string().nullable(),
  /** The outbound survey email as sent; null while held. */
  email: SurveyEmail.nullable(),
  reply: SurveyReply.nullable(),
  /** Shown while status is sent and no reply is read, e.g. "No reply read yet for this survey." */
  waitingNote: z.string().nullable(),
  insight: SurveyInsightRecord.nullable(),
  /** "Why, Linked to the Case" card text. */
  caseLink: z.object({ ticketId: z.string(), ticketStatus: z.enum(["open", "resolved", "disputed"]), explanation: z.string().nullable(), chatId: z.string().nullable() }),
  /** "Action" card text. */
  action: z.string().nullable(),
  evaluationTriggered: z.boolean(),
  /** Why an evaluation was or was not started. Not triggered: "Airis starts an evaluation when the score is 3 or below, or the reply says the issue is unresolved." */
  evaluationNote: z.string().nullable(),
  evaluation: Evaluation.nullable(),
});
export type SurveyItem = z.infer<typeof SurveyItem>;

export const SurveyTile = z.object({
  key: z.enum(["sent", "replies_read", "evaluations_triggered", "escalations"]),
  label: z.string(),
  /** e.g. "5 sent · 2 held", "4 of 5", "3 of 4 replies", "1 to model · 1 to human". */
  value: z.string(),
  note: z.string(),
});
export type SurveyTile = z.infer<typeof SurveyTile>;

export const SurveyCounts = z.object({
  /** sent + replied */
  sent: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(),
  replied: z.number().int().nonnegative(),
  awaitingReply: z.number().int().nonnegative(),
  /** Replies waiting unread in Mailpit now. */
  unreadInMailbox: z.number().int().nonnegative(),
  evaluationsTriggered: z.number().int().nonnegative(),
  escalatedToReferenceModel: z.number().int().nonnegative(),
  escalatedToHumanReviewer: z.number().int().nonnegative(),
});
export type SurveyCounts = z.infer<typeof SurveyCounts>;

/** GET /v1/surveys query. Defaults: all statuses, newest first. */
export const SurveyListQuery = z.object({ status: SurveyStatus.optional() });
export type SurveyListQuery = z.infer<typeof SurveyListQuery>;

/** GET /v1/surveys (the Caira Survey Insights view). Tiles are for display; counts are the same figures as numbers. */
export const SurveyInsightsView = z.object({
  tiles: z.array(SurveyTile).length(4),
  counts: SurveyCounts,
  confidenceThreshold: Confidence,
  mailbox: z.object({ unread: z.number().int().nonnegative(), lastReadAt: z.string().nullable() }),
  items: z.array(SurveyItem),
});
export type SurveyInsightsView = z.infer<typeof SurveyInsightsView>;

/** GET /v1/surveys/{id} (the log line on the Survey screen when a row is picked). 404 ApiError when unknown. */
export const SurveyDetailResponse = SurveyItem;

// ---------- Caira: POST /v1/surveys/mailbox/read ----------

/** POST /v1/surveys/mailbox/read. unreadOnly defaults to true. */
export const ReadMailbox = z.object({ unreadOnly: z.boolean().default(true) });
export type ReadMailbox = z.infer<typeof ReadMailbox>;

export const MailboxReply = z.object({
  surveyId: z.string(),
  ticketId: z.string(),
  customerName: z.string(),
  mailMessageId: z.string(),
  receivedAt: z.string(),
  score: Score,
  text: z.string(),
});
export type MailboxReply = z.infer<typeof MailboxReply>;

export const EvaluationStarted = z.object({
  evaluationId: z.string(),
  surveyId: z.string(),
  finding: z.string(),
  route: EvaluationRoute,
  risk: Risk,
  approvalRequired: z.boolean(),
});
export type EvaluationStarted = z.infer<typeof EvaluationStarted>;

/** POST /v1/surveys/mailbox/read response. Replies are matched to a survey by the case id in the subject; unmatched mail is counted, not stored. */
export const MailboxReadResponse = z.object({
  readAt: z.string(),
  mailbox: z.object({ unreadBefore: z.number().int().nonnegative(), unreadAfter: z.number().int().nonnegative() }),
  replies: z.array(MailboxReply),
  insights: z.array(SurveyInsightRecord),
  evaluationsStarted: z.array(EvaluationStarted),
  unmatched: z.number().int().nonnegative(),
  auditId: z.string(),
});
export type MailboxReadResponse = z.infer<typeof MailboxReadResponse>;

// ---------- Evaluations: POST /v1/evaluations, GET /v1/evaluations, GET /v1/evaluations/{id} ----------

/**
 * POST /v1/evaluations. survey: a replied survey (started automatically on score 3 or below). post_call: a completed voice call by ticket.
 * live: a chat by id. 409 ApiError when the survey has no reply yet; 404 for unknown ids.
 */
export const StartEvaluation = z.discriminatedUnion("source", [
  z.object({ source: z.literal("survey"), surveyId: z.string() }),
  z.object({ source: z.literal("post_call"), ticketId: z.string(), callId: z.string().optional() }),
  z.object({ source: z.literal("live"), chatId: z.string() }),
]);
export type StartEvaluation = z.infer<typeof StartEvaluation>;

/** POST /v1/evaluations response. 201 when started, 200 with duplicate true when one already exists for that source. */
export const StartEvaluationResponse = z.object({ evaluation: Evaluation, duplicate: z.boolean(), auditId: z.string() });
export type StartEvaluationResponse = z.infer<typeof StartEvaluationResponse>;

/** GET /v1/evaluations query. */
export const EvaluationListQuery = z.object({
  source: EvaluationSource.optional(),
  route: EvaluationRoute.optional(),
  risk: Risk.optional(),
  surveyId: z.string().optional(),
});
export type EvaluationListQuery = z.infer<typeof EvaluationListQuery>;

/** GET /v1/evaluations */
export const EvaluationList = z.object({ total: z.number().int().nonnegative(), evaluations: z.array(Evaluation) });
export type EvaluationList = z.infer<typeof EvaluationList>;

export const VoiceTranscriptLine = z.object({
  /** "L0", "L1" ...: "L" plus the zero-based position. Criteria point at these ids. */
  id: z.string(),
  /** "00:02" */
  t: z.string(),
  who: z.enum(["Agent", "Customer"]),
  text: z.string(),
});
export type VoiceTranscriptLine = z.infer<typeof VoiceTranscriptLine>;

export const VoiceCriterion = z.object({
  id: z.string(),
  name: z.string(),
  result: z.enum(["Met", "Not Met"]),
  why: z.string(),
  /** Transcript line ids to highlight when the criterion is chosen. Highlight is purple when Met, red tint when Not Met (web decides colour from result). */
  evidenceLines: z.array(z.string()),
});
export type VoiceCriterion = z.infer<typeof VoiceCriterion>;

/** The post-call voice evaluation view. Carried by GET /v1/evaluations/{id} when source is post_call and a transcript exists. */
export const VoiceEvaluation = z.object({
  customerName: z.string(),
  agentName: z.string(),
  ticketId: z.string(),
  /** "Voice · 28 Nov, 1:58 pm · 6:04 · Agent Hafiz · Ticket DEMO-103154 · Evaluated 3 minutes after the call ended" */
  callLine: z.string(),
  /** Panel subtitle, e.g. "Rubric QA-Voice v2.7 · airis-distilled v1.4 · confidence 0.88, no escalation". */
  summaryLine: z.string(),
  score: z.number().int().min(0),
  maxScore: z.literal(100),
  transcript: z.array(VoiceTranscriptLine),
  criteria: z.array(VoiceCriterion),
});
export type VoiceEvaluation = z.infer<typeof VoiceEvaluation>;

/** GET /v1/evaluations/{id}. voice is non-null only for post-call evaluations with a transcript (EV-88067). 404 ApiError when unknown. */
export const EvaluationDetail = Evaluation.extend({ voice: VoiceEvaluation.nullable() });
export type EvaluationDetail = z.infer<typeof EvaluationDetail>;

// ---------- Evaluations: POST /v1/evaluations/{id}/recommendation/approve ----------

/** POST /v1/evaluations/{id}/recommendation/approve. The approver is the signed-in agent; note is optional and goes to the audit payload. */
export const ApproveRecommendation = z.object({ note: z.string().max(500).optional() });
export type ApproveRecommendation = z.infer<typeof ApproveRecommendation>;

/** 200 response. */
export const ApproveRecommendationResponse = z.object({
  evaluationId: z.string(),
  approver: z.string(),
  approvedAt: z.string(),
  auditId: z.string(),
  approval: ApprovalState,
});
export type ApproveRecommendationResponse = z.infer<typeof ApproveRecommendationResponse>;

/**
 * 409 response: already_approved (carries approvedBy and approvedAt), approval_not_required (risk is low),
 * review_pending (the evaluation still awaits its human review). 403 is a plain ApiError (not signed in, or Live Production).
 */
export const ApprovalConflict = z.object({
  error: z.string(),
  code: z.enum(["already_approved", "approval_not_required", "review_pending"]),
  approvedBy: z.string().nullable().optional(),
  approvedAt: z.string().nullable().optional(),
});
export type ApprovalConflict = z.infer<typeof ApprovalConflict>;

// ---------- Reviews: GET /v1/reviews, POST /v1/reviews/{id} ----------

/** GET /v1/reviews query. status defaults to pending. */
export const ReviewListQuery = z.object({ status: z.enum(["pending", "completed", "all"]).default("pending") });
export type ReviewListQuery = z.infer<typeof ReviewListQuery>;

/** What a review created. coaching_item and rubric_proposal and calibration_case and knowledge_update are mutually exclusive per review. */
export const ReviewFollowUp = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("coaching_item"), id: z.string(), agentName: z.string(), text: z.string(), createdAt: z.string() }),
  z.object({ kind: z.literal("rubric_proposal"), id: z.string(), rubric: z.string(), text: z.string(), createdAt: z.string() }),
  z.object({ kind: z.literal("calibration_case"), id: z.string(), text: z.string(), createdAt: z.string() }),
  z.object({ kind: z.literal("knowledge_update"), id: z.string(), text: z.string(), createdAt: z.string() }),
]);
export type ReviewFollowUp = z.infer<typeof ReviewFollowUp>;

/** The outcome text shown on a completed queue card: "Upheld." or "Overridden: ..." plus the next-step line. */
export const ReviewResult = z.object({
  review: ReviewRecord,
  outcomeText: z.string(),
  nextText: z.string(),
  followUp: ReviewFollowUp.nullable(),
});
export type ReviewResult = z.infer<typeof ReviewResult>;

export const ReviewQueueItem = z.object({
  /** The evaluation id (EV-88302). POST /v1/reviews/{id} takes this id. */
  id: z.string(),
  /** Display channel: "Voice", "WhatsApp", "Email". */
  channel: z.string(),
  agentName: z.string(),
  referenceConfidence: Confidence,
  finding: z.string(),
  evidence: z.string(),
  status: ReviewStatus,
  /** The override button reads "Override: {reason}"; explanation is stored as the review reason when overriding with it. */
  suggestedOverride: z.object({ reason: z.string(), explanation: z.string() }),
  /** Null while pending. */
  result: ReviewResult.nullable(),
});
export type ReviewQueueItem = z.infer<typeof ReviewQueueItem>;

export const CalibrationTile = z.object({
  key: z.enum(["reviewed_cases", "reviewer_agreement", "overrides", "coaching_items"]),
  label: z.string(),
  value: z.string(),
  note: z.string(),
});

/** The Calibration tab: tiles, counts as numbers, and the "What Reviews Changed This Month" lines. All computed by the API. */
export const CalibrationSummary = z.object({
  month: z.string(),
  reviewedCases: z.number().int().nonnegative(),
  overrides: z.number().int().nonnegative(),
  coachingItems: z.number().int().nonnegative(),
  rubricChangesProposed: z.number().int().nonnegative(),
  rubricChangesApproved: z.number().int().nonnegative(),
  knowledgeArticlesUpdated: z.number().int().nonnegative(),
  /** Distilled model against human outcome, 0 to 1. */
  reviewerAgreement: Confidence,
  pendingReviews: z.number().int().nonnegative(),
  tiles: z.array(CalibrationTile).length(4),
  changes: z.array(z.object({ key: z.enum(["rubric", "knowledge", "coaching", "service_processes"]), label: z.string(), text: z.string(), tone: z.enum(["purple", "green", "amber"]) })),
});
export type CalibrationSummary = z.infer<typeof CalibrationSummary>;

/** GET /v1/reviews?status=pending */
export const ReviewQueue = z.object({ pendingCount: z.number().int().nonnegative(), reviews: z.array(ReviewQueueItem), calibration: CalibrationSummary });
export type ReviewQueue = z.infer<typeof ReviewQueue>;

/**
 * POST /v1/reviews/{id} body: ReviewOutcome. This is the strict form the API validates with:
 * an override must carry a reason (400 ApiError otherwise). Upholding needs none.
 */
export const ReviewSubmission = ReviewOutcome.refine((r) => r.outcome === "upheld" || (r.reason ?? "").trim().length > 0, { message: "An override needs a reason", path: ["reason"] });
export type ReviewSubmission = z.infer<typeof ReviewSubmission>;

/** POST /v1/reviews/{id} 200 response. 404 unknown evaluation; 409 ApiError when already reviewed. */
export const ReviewResponse = ReviewResult.extend({
  item: ReviewQueueItem,
  calibration: CalibrationSummary,
  pendingCount: z.number().int().nonnegative(),
  auditId: z.string(),
});
export type ReviewResponse = z.infer<typeof ReviewResponse>;

// ---------- Metrics ----------
const Month = z.string().regex(/^\d{4}-\d{2}$/);
export const MetricsQuery = z.object({ month: Month.optional() });
export type MetricsQuery = z.infer<typeof MetricsQuery>;

export const HeadlineCard = z.object({
  key: z.enum(["qa_coverage", "evaluations_per_month", "qa_team", "voice_and_digital"]),
  label: z.string(),
  value: z.string(),
  note: z.string(),
  /** True for the one Daythree red accent on the screen (Dedicated QA Team). */
  accent: z.boolean(),
});

/** GET /v1/metrics/coverage. Headline cards are the APICTA-submission figures; inScope and evaluated are the simulated month. */
export const CoverageMetrics = z.object({
  month: Month,
  /** "Simulated Month · November 2026" */
  monthLabel: z.string(),
  inScope: z.number().int().nonnegative(),
  evaluated: z.number().int().nonnegative(),
  /** evaluated / inScope, 0 to 1. */
  coverage: Confidence,
  manualCoverage: Confidence,
  evaluationsPerMonth: z.number().int().nonnegative(),
  qaTeam: z.object({ before: z.number().int(), after: z.number().int(), redirected: z.number().int() }),
  heads: z.array(HeadlineCard).length(4),
  /** "Top row: results stated in the APICTA submission. Everything below it is simulated data for this demonstration." */
  disclosure: z.string(),
});
export type CoverageMetrics = z.infer<typeof CoverageMetrics>;

/**
 * GET /v1/metrics/spend query. qaCostPerPersonRm is the judge's own monthly QA cost per person.
 * Defaults to the scenario example (4500); the screen's stepper is 1000 to 20000 in steps of 500, the API accepts any integer in that range.
 */
export const SpendQuery = z.object({
  month: Month.optional(),
  qaCostPerPersonRm: z.coerce.number().int().min(1000).max(20000).default(4500),
});
export type SpendQuery = z.infer<typeof SpendQuery>;

export const SpendLine = z.object({
  key: z.enum(["input_tokens", "output_tokens", "voice_transcription", "infrastructure"]),
  /** "Input tokens" */
  item: z.string(),
  /** "398.6 M", "240,136 min", "" for infrastructure. */
  volume: z.string(),
  volumeValue: z.number().nonnegative().nullable(),
  costRm: z.number().nonnegative(),
});
export type SpendLine = z.infer<typeof SpendLine>;

export const BusinessCaseRow = z.object({
  key: z.enum(["interactions_evaluated", "monthly_cost", "cost_per_evaluation", "qa_staff_redirected"]),
  measure: z.string(),
  /** Display strings, already formatted: "About 4,000", "RM 135,000", "RM 33.75", "—". */
  manual: z.string(),
  withAiris: z.string(),
});

/**
 * GET /v1/metrics/spend. Everything is recomputed by the API on every call from the ai_usage totals and qaCostPerPersonRm.
 * Rounding: costPerEvaluationRm to 2 decimals, other Rm figures to whole ringgit in table strings, full precision in numbers.
 */
export const SpendMetrics = z.object({
  month: Month,
  qaCostPerPersonRm: z.number().int(),
  lines: z.array(SpendLine),
  /** Sum of lines (14,990 for November). */
  totalAiCostRm: z.number().nonnegative(),
  /** Evaluations the month's cost covers (80,412). */
  evaluations: z.number().int().nonnegative(),
  /** What the ai_usage table contributed to these totals (simulated month baseline excluded). */
  aiUsage: z.object({ rows: z.number().int().nonnegative(), evaluations: z.number().int().nonnegative(), tokensIn: z.number().int().nonnegative(), tokensOut: z.number().int().nonnegative(), transcriptionMin: z.number().nonnegative(), costRm: z.number().nonnegative() }),
  manual: z.object({ qaStaff: z.number().int(), interactionsPerMonth: z.number().int(), monthlyCostRm: z.number(), costPerEvaluationRm: z.number() }),
  withAiris: z.object({ qaStaff: z.number().int(), evaluations: z.number().int(), qaCostRm: z.number(), aiCostRm: z.number(), monthlyCostRm: z.number(), costPerEvaluationRm: z.number() }),
  qaStaffRedirected: z.number().int(),
  saving: z.object({ monthlyRm: z.number(), perEvaluationRm: z.number(), percent: z.number() }),
  /** The "Business Case on Your Baseline" table, formatted. */
  table: z.array(BusinessCaseRow).length(4),
  /** The "Total AI Cost" footer row: { label: "Total AI Cost", volume: "80,412 evaluations", cost: "14,990" }. */
  totalRow: z.object({ label: z.string(), volume: z.string(), cost: z.string() }),
  footnote: z.string(),
});
export type SpendMetrics = z.infer<typeof SpendMetrics>;

export const RouteCount = z.object({
  route: EvaluationRoute,
  /** "Distilled model only", "Escalated to reference model", "Escalated to human reviewer" */
  label: z.string(),
  count: z.number().int().nonnegative(),
  /** 0 to 1; shareLabel is the same figure as shown, e.g. "91.5%". Bar width is share. */
  share: Confidence,
  shareLabel: z.string(),
  /** Hover text, e.g. "Confidence at or above 0.80 on first pass". */
  tooltip: z.string(),
  /** "73,594 · 91.5%" */
  valueLabel: z.string(),
});
export type RouteCount = z.infer<typeof RouteCount>;

const ModelComparison = z.object({ agreement: Confidence, costPerEvaluationRm: z.number().nonnegative(), shareOfEvaluations: Confidence });

/** GET /v1/metrics/routing */
export const RoutingMetrics = z.object({
  month: Month,
  total: z.number().int().nonnegative(),
  threshold: Confidence,
  routes: z.array(RouteCount).length(3),
  distillation: z.object({ casesCompared: z.number().int(), distilled: ModelComparison, reference: ModelComparison }),
  /** Rows of "Distilled Model Against Reference Model", formatted: ["Agreement with human reviewer", "91.2%", "94.6%"]. */
  distillationTable: z.array(z.object({ measure: z.string(), distilled: z.string(), reference: z.string() })).length(3),
  /** "Below the 0.80 confidence threshold a result goes to the reference model, then to a human reviewer if still below." */
  footnote: z.string(),
});
export type RoutingMetrics = z.infer<typeof RoutingMetrics>;

export const Improvement = z.object({
  id: z.string(),
  fix: z.string(),
  fromEvaluationId: z.string(),
  measure: z.string(),
  before: z.string(),
  /** "9.7%", or "Day 12 of 30" while measuring. */
  after: z.string(),
  status: z.enum(["verified", "measuring"]),
  statusLabel: z.string(),
  tone: Tone,
});
export type Improvement = z.infer<typeof Improvement>;

/** GET /v1/metrics/improvements */
export const ImprovementsMetrics = z.object({
  month: Month,
  improvements: z.array(Improvement),
  /** "A gain counts in ROI only after its 30-day measurement window shows the change." */
  footnote: z.string(),
});
export type ImprovementsMetrics = z.infer<typeof ImprovementsMetrics>;

// =====================================================================================
// Workbench Option 1 ("Enterprise Split"). Additive only.
// =====================================================================================

/**
 * POST /v1/chats/{id}/messages/check: runs the same Airis message check that sending runs, on a draft,
 * without sending it, posting a message, advancing the step or changing the chat's block state.
 * The web app uses it after Use Rewrite; sending still re-checks on the server.
 */
export const CheckDraft = z.object({ text: z.string().min(1).max(4000) });
export const CheckDraftResponse = z.object({ chatId: z.string(), text: z.string(), check: MessageCheck, advisories: DraftAdvisories.nullable().default(null), /** Articulator AI: how well the draft suits this customer. Null when the chat has no reader. */ articulator: z.lazy(() => ArticulatorCheck).nullable().default(null), /** No Next Step: always returned by a check. */ nextStep: NextStepFlag.nullable().default(null) });

/**
 * POST /v1/chats/{id}/case: opens (new), reopens (reopen) or attaches to (follow_up) the case Airis recommends,
 * with the same ticket logic closing uses. action must match the recommendation (409 otherwise).
 * Idempotent per chat: a second call returns the same ticket with alreadyOpen true. Audited as case.opened.
 * A linked prior ticket is never changed by a new case.
 */
export const OpenCase = z.object({ action: CaseAction });
export const OpenCaseResponse = z.object({
  chatId: z.string(),
  caseAction: CaseAction,
  ticketId: z.string(),
  ticketStatus: TicketStatus,
  linkedTicket: z.string().nullable(),
  linkedTicketStatus: TicketStatus.nullable(),
  alreadyOpen: z.boolean(),
});

// =====================================================================================
// Gold Case Management and Gold Case Playbooks. Additive only.
// Routes, statuses, audit names, seed and builder notes: docs/gold-cases.md
// =====================================================================================

export const Permission = z.enum(["gold_case.submit", "gold_case.review"]);
export type Permission = z.infer<typeof Permission>;

/** GET /v1/auth/demo-users: the seeded demo people the header can switch between. */
export const DemoUser = z.object({ id: z.string(), name: z.string(), role: z.string(), team: z.string(), permissions: z.array(Permission) });
export const DemoUsers = z.object({ users: z.array(DemoUser) });
export type DemoUser = z.infer<typeof DemoUser>;

/** Where a Gold Case came from. qa_interaction and resolved_case are real cases; authored_example is written by a person. */
export const GoldCaseSource = z.enum(["qa_interaction", "resolved_case", "authored_example"]);
export type GoldCaseSource = z.infer<typeof GoldCaseSource>;
/** Library status. revisionPending on the summary says an approved case also has a newer version awaiting review. */
export const GoldCaseStatus = z.enum(["pending_review", "approved", "returned", "withdrawn"]);
export type GoldCaseStatus = z.infer<typeof GoldCaseStatus>;
/** One version's own status. superseded: an approved version replaced by a newer approved one. */
export const VersionStatus = z.enum(["pending_review", "approved", "returned", "superseded", "withdrawn"]);

/** GET /v1/gold-cases/taxonomy (YAML: packages/scenarios/data/gold-cases.yaml). */
export const GoldTaxonomy = z.object({
  categories: z.array(z.object({ id: z.string(), label: z.string(), scenarios: z.array(z.object({ id: z.string(), label: z.string() })) })),
  /** Teams a case can be scoped to (the agents' access scope). */
  teams: z.array(z.string()),
});
export type GoldTaxonomy = z.infer<typeof GoldTaxonomy>;

/** A transcript turn of a QA reviewed interaction ("L0", "L1", ...), shown for highlighting and stored as a snapshot. */
export const GoldTurn = z.object({ id: z.string(), time: z.string(), who: z.string(), text: z.string() });
export type GoldTurn = z.infer<typeof GoldTurn>;
export const GoldEvidence = z.object({ qaScore: z.number().nullable(), maxScore: z.number().nullable(), reviewerNotes: z.string().nullable() });

/** GET /v1/gold-cases/sources?sourceType=qa_interaction|resolved_case: what can be nominated (reviewed evaluations; resolved tickets). */
export const GoldSourceQuery = z.object({ sourceType: z.enum(["qa_interaction", "resolved_case"]) });
export const GoldSourceOption = z.object({ ref: z.string(), label: z.string(), categoryId: z.string().nullable(), scenarioId: z.string().nullable(), date: z.string() });
export const GoldSourceList = z.object({ sources: z.array(GoldSourceOption) });

/**
 * GET /v1/gold-cases/prefill?sourceType=&sourceRef=: what the form starts with. 404 unknown ref.
 * 409 when a resolved_case ticket is not resolved, or a qa_interaction has no QA result.
 */
export const GoldPrefillQuery = z.object({ sourceType: z.enum(["qa_interaction", "resolved_case"]), sourceRef: z.string().min(1) });
export const GoldPrefill = z.object({
  sourceType: GoldCaseSource,
  sourceRef: z.string(),
  /** e.g. "Resolved Case DEMO-104233 · Roaming › Activation · Closed 7 Dec" or "Voice · Agent Hafiz · DEMO-103154 · QA 83/100". */
  sourceLabel: z.string(),
  categoryId: z.string().nullable(),
  scenarioId: z.string().nullable(),
  /** qa_interaction only: the turns the reviewer can highlight. Empty for a resolved case. */
  turns: z.array(GoldTurn),
  /** Supporting evidence where available: the QA score and the QA reviewer's notes. Never publishes anything on its own. */
  evidence: GoldEvidence,
});
export type GoldPrefill = z.infer<typeof GoldPrefill>;

/** The reusable guidance every source type captures, in one form. Customer identifiers must be removed (attested, and scanned on the server). */
export const GoldCaseContent = z.object({
  categoryId: z.string().min(1),
  scenarioId: z.string().min(1),
  title: z.string().trim().min(5).max(120),
  /** What the agent did well / the recommended handling. One step per line reads best. */
  recommendedHandling: z.string().trim().min(20).max(2000),
  /** When this guidance applies. */
  appliesWhen: z.string().trim().min(10).max(600),
  /** authored_example only: the written or uploaded example (one .txt or .md file, read as text in the browser). */
  exampleContent: z.string().trim().min(20).max(6000).nullable(),
  exampleFileName: z.string().regex(/\.(txt|md)$/i, "Upload a .txt or .md file").nullable(),
  /** qa_interaction only: highlighted turn ids (at least one). */
  highlights: z.array(z.string()),
  /** Submitter's note on the QA evidence (optional). */
  reviewerNotes: z.string().trim().max(600).nullable(),
  /** Access scope: the teams whose agents may see it in Agent Assist. */
  teamScope: z.array(z.string()).min(1),
  /** The submitter confirms the reusable content has no customer identifiers. */
  identifiersRemoved: z.literal(true, { errorMap: () => ({ message: "Confirm you removed customer identifiers" }) }),
});
export type GoldCaseContent = z.infer<typeof GoldCaseContent>;

/**
 * POST /v1/gold-cases (permission gold_case.submit). sourceRef is required for qa_interaction (an evaluation id) and resolved_case
 * (a resolved ticket id) and must be null for authored_example. 422 IdentifierFindings when the scan finds a customer identifier.
 * Creates GC-xxxx version 1, pending review, assigned to an authorised reviewer who is not the submitter. Audited gold_case.submitted.
 */
export const GoldCaseSubmission = GoldCaseContent.extend({ sourceType: GoldCaseSource, sourceRef: z.string().min(1).nullable() });
export type GoldCaseSubmission = z.infer<typeof GoldCaseSubmission>;
/** POST /v1/gold-cases/{id}/revisions (gold_case.submit): new content, same source. Always a new pending version; an approved version stays live until the revision is approved. */
export const GoldCaseRevision = GoldCaseContent;

/** 422 body when reusable content holds a customer identifier. match is masked (first and last character only). */
export const IdentifierFindings = z.object({
  error: z.string(),
  findings: z.array(z.object({ field: z.string(), kind: z.enum(["nric", "phone", "email", "postcode", "customer_name"]), match: z.string() })),
});
export type IdentifierFindings = z.infer<typeof IdentifierFindings>;

/** Who did what. Names are display names ("Aisyah R."). */
export const GoldVersionView = z.object({
  version: z.number().int().positive(),
  status: VersionStatus,
  content: GoldCaseContent.omit({ identifiersRemoved: true }),
  categoryLabel: z.string(),
  scenarioLabel: z.string(),
  /** Snapshot of the highlighted turns (qa_interaction). */
  highlightedTurns: z.array(GoldTurn),
  evidence: GoldEvidence,
  submittedBy: z.string(),
  submittedAt: z.string(),
  assignedReviewer: z.string(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  /** Approval note, or the reason it was returned or withdrawn. */
  decisionNote: z.string().nullable(),
});
export type GoldVersionView = z.infer<typeof GoldVersionView>;

export const GoldCaseSummary = z.object({
  id: z.string(),
  title: z.string(),
  categoryId: z.string(),
  categoryLabel: z.string(),
  scenarioId: z.string(),
  scenarioLabel: z.string(),
  sourceType: GoldCaseSource,
  /** "Resolved Case", "QA Reviewed Interaction" or "Authored Example". */
  sourceTypeLabel: z.string(),
  sourceRef: z.string().nullable(),
  status: GoldCaseStatus,
  revisionPending: z.boolean(),
  submittedBy: z.string(),
  approvedBy: z.string().nullable(),
  lastApprovedAt: z.string().nullable(),
  /** The latest decision note: approval note, return reason or withdrawal reason. */
  reviewNotes: z.string().nullable(),
  teamScope: z.array(z.string()),
  liveVersion: z.number().int().nullable(),
  latestVersion: z.number().int(),
  /** Approved playbooks that cite it. */
  playbookCount: z.number().int().nonnegative(),
});
export type GoldCaseSummary = z.infer<typeof GoldCaseSummary>;

/** GET /v1/gold-cases?q=&categoryId=&sourceType=&status= (any signed-in person). q searches title, handling, applies-when and id. */
export const GoldCaseListQuery = z.object({ q: z.string().optional(), categoryId: z.string().optional(), sourceType: GoldCaseSource.optional(), status: GoldCaseStatus.optional() });
export const GoldCaseList = z.object({ total: z.number().int().nonnegative(), items: z.array(GoldCaseSummary) });

/** One audit_events row, for the history timeline. */
export const AuditEntry = z.object({ id: z.string(), at: z.string(), actor: z.string(), action: z.string(), summary: z.string() });

/** Approved cases in the same category, for duplicate and conflict checks. similarity is word overlap of handling and applies-when (0 to 1). */
export const GoldComparison = z.object({
  id: z.string(),
  title: z.string(),
  scenarioLabel: z.string(),
  sourceType: GoldCaseSource,
  recommendedHandling: z.string(),
  appliesWhen: z.string(),
  similarity: z.number().min(0).max(1),
  /** possible_duplicate: similarity >= 0.45. same_scenario: same scenario, so check the handling agrees. null otherwise. */
  hint: z.enum(["possible_duplicate", "same_scenario"]).nullable(),
});

/** GET /v1/gold-cases/{id} */
export const GoldCaseDetail = GoldCaseSummary.extend({
  live: GoldVersionView.nullable(),
  /** The newest version awaiting review, if any. */
  pending: GoldVersionView.nullable(),
  versions: z.array(GoldVersionView),
  sameCategory: z.array(GoldComparison),
  history: z.array(AuditEntry),
  playbooks: z.array(z.object({ id: z.string(), title: z.string(), status: GoldCaseStatus })),
});
export type GoldCaseDetail = z.infer<typeof GoldCaseDetail>;

/**
 * POST /v1/gold-cases/{id}/decision and POST /v1/playbooks/{id}/decision (gold_case.review; only the assigned reviewer, never the submitter: 403).
 * Acts on the pending version. return needs a reason. Audited gold_case.approved / gold_case.returned (playbook.approved / playbook.returned).
 */
export const ReviewDecision = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve"), note: z.string().trim().max(600).optional() }),
  z.object({ decision: z.literal("return"), reason: z.string().trim().min(10, "Say why it is being returned").max(600) }),
]);
export type ReviewDecision = z.infer<typeof ReviewDecision>;
/** POST /v1/gold-cases/{id}/withdraw and POST /v1/playbooks/{id}/withdraw (gold_case.review). Removes it from live guidance at once. */
export const Withdraw = z.object({ reason: z.string().trim().min(10, "Say why it is being withdrawn").max(600) });

/** Every write returns the item's id, its new status, the version acted on, who reviews it next and the audit row id. */
export const GoldWriteResponse = z.object({ id: z.string(), kind: z.enum(["gold_case", "playbook"]), status: GoldCaseStatus, version: z.number().int(), assignedReviewer: z.string().nullable(), auditId: z.string() });
export type GoldWriteResponse = z.infer<typeof GoldWriteResponse>;

/** GET /v1/gold-cases/queue: one approval queue for Gold Cases and Playbooks (pending versions). Any signed-in person may read it. */
export const GoldQueueItem = z.object({
  kind: z.enum(["gold_case", "playbook"]),
  id: z.string(),
  version: z.number().int(),
  title: z.string(),
  categoryLabel: z.string(),
  scenarioLabel: z.string(),
  /** Gold Cases only. */
  sourceType: GoldCaseSource.nullable(),
  submittedBy: z.string(),
  submittedAt: z.string(),
  assignedReviewer: z.string(),
  assignedToMe: z.boolean(),
  /** A change to something already approved (needs fresh approval). */
  isRevision: z.boolean(),
});
export const GoldQueue = z.object({ items: z.array(GoldQueueItem) });
export type GoldQueueItem = z.infer<typeof GoldQueueItem>;

// ---------- Playbooks ----------

/**
 * How Daisy can tell an item is done. Only verified system data or the agent's confirmation completes an item:
 * - identity_verified, case_opened: trusted system data.
 * - agent_said: any keyword in a reply the agent SENT (it passed the Airis check and is on record), so it counts as system data.
 * - customer_said: never completes an item on its own. Daisy shows the matching customer line as a suggestion and the agent confirms.
 * - agent_confirms: Daisy cannot verify it, so the agent is asked to confirm. Decision steps always need the agent to choose a path.
 */
export const PlaybookSignal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("identity_verified") }),
  z.object({ kind: z.literal("case_opened") }),
  z.object({ kind: z.literal("customer_said"), any: z.array(z.string().min(2)).min(1) }),
  z.object({ kind: z.literal("agent_said"), any: z.array(z.string().min(2)).min(1) }),
  z.object({ kind: z.literal("agent_confirms") }),
]);
export type PlaybookSignal = z.infer<typeof PlaybookSignal>;

/** Shared by checks and steps. doneLabel is the short "So far" wording ("Identity verified"); detail is the instruction shown on the current step; articleId names the knowledge article for policy and pricing. */
const ItemExtras = {
  doneLabel: z.string().trim().max(80).nullable().default(null),
  detail: z.string().trim().max(400).nullable().default(null),
  articleId: z.string().nullable().default(null),
};
export const PlaybookCheck = z.object({ id: z.string(), text: z.string().trim().min(3).max(200), signal: PlaybookSignal, ...ItemExtras });
export const PlaybookBranch = z.object({ when: z.string().trim().min(3, "Say when this path applies").max(200), then: z.string().trim().min(3).max(300), goldCaseIds: z.array(z.string()) });
export const PlaybookStep = z.object({
  id: z.string(),
  text: z.string().trim().min(3).max(200),
  /** decision: a decision point with two or more branches; step: an ordinary step with no branches. */
  kind: z.enum(["step", "decision"]),
  branches: z.array(PlaybookBranch),
  signal: PlaybookSignal,
  /** Flagged by a reviewer for later straight-through-processing tests. Never authorises automated execution. */
  stpCandidate: z.boolean(),
  stpNote: z.string().max(300).nullable(),
  ...ItemExtras,
});
export type PlaybookStep = z.infer<typeof PlaybookStep>;

/**
 * The short, editable checklist. Sent as PlaybookSubmission to POST /v1/playbooks (gold_case.review) and POST /v1/playbooks/{id}/revisions.
 * Every linked Gold Case must be approved and in the same category. A decision step needs two or more branches, each with when and then.
 */
export const PlaybookContent = z.object({
  categoryId: z.string().min(1),
  scenarioId: z.string().min(1),
  title: z.string().trim().min(5).max(120),
  goldCaseIds: z.array(z.string()).min(1, "Link at least one approved Gold Case"),
  appliesWhen: z.string().trim().min(10).max(600),
  verify: z.array(PlaybookCheck).min(1).max(6),
  steps: z
    .array(PlaybookStep)
    .min(1)
    .max(10)
    .refine((steps) => steps.every((s) => (s.kind === "decision" ? s.branches.length >= 2 : s.branches.length === 0)), { message: "A decision point needs two or more paths; a step has none" }),
  escalateWhen: z.string().trim().min(10).max(600),
  closeWhen: z.string().trim().min(10).max(600),
  /** One short guardrail shown under the checklist, e.g. "Proceed with activation only after consent." */
  notice: z.string().trim().max(200).nullable().default(null),
  teamScope: z.array(z.string()).min(1),
});
export type PlaybookContent = z.infer<typeof PlaybookContent>;

/** POST /v1/playbooks/draft (gold_case.review): Airis drafts the checklist from the linked approved Gold Cases (task playbook_draft; metered; audited playbook.drafted). */
export const PlaybookDraftRequest = z.object({ categoryId: z.string().min(1), scenarioId: z.string().min(1), goldCaseIds: z.array(z.string()).min(1) });
/** Where the linked cases suggest different actions. The draft holds a decision step (stepId) with one branch per option and an empty when the reviewer must fill. */
export const PlaybookDifference = z.object({
  id: z.string(),
  topic: z.string(),
  stepId: z.string(),
  options: z.array(z.object({ goldCaseId: z.string(), sourceType: GoldCaseSource, action: z.string() })).min(2),
});
export type PlaybookDifference = z.infer<typeof PlaybookDifference>;
/** The draft is looser than PlaybookContent: branch when may be empty until the reviewer says when each path applies. */
export const PlaybookDraft = PlaybookContent.omit({ steps: true, teamScope: true }).extend({
  steps: z.array(PlaybookStep.extend({ branches: z.array(PlaybookBranch.extend({ when: z.string() })) })),
});
export const PlaybookDraftResponse = z.object({ draft: PlaybookDraft, differences: z.array(PlaybookDifference), confidence: z.number().min(0).max(1), model: z.string(), auditId: z.string() });

/**
 * POST /v1/playbooks and POST /v1/playbooks/{id}/revisions body: the content plus the differences from an Airis draft that the reviewer
 * resolved (stored in playbook_versions.resolved_differences and shown to the approver). Empty when written by hand.
 */
export const PlaybookSubmission = PlaybookContent.extend({ resolvedDifferences: z.array(PlaybookDifference).default([]) });
export type PlaybookSubmission = z.infer<typeof PlaybookSubmission>;
export type PlaybookDraftResponse = z.infer<typeof PlaybookDraftResponse>;

/**
 * POST /v1/playbooks/{id}/stp (gold_case.review): flag or unflag one step as an STP candidate. Not a material change: applied to the
 * live and pending versions in place, no fresh approval, audited playbook.stp_flagged. Never turns on automation.
 */
export const StpFlag = z.object({ stepId: z.string(), candidate: z.boolean(), note: z.string().trim().max(300).nullable() });

export const PlaybookVersionView = z.object({
  version: z.number().int().positive(),
  status: VersionStatus,
  content: PlaybookContent,
  categoryLabel: z.string(),
  scenarioLabel: z.string(),
  /** Set when the version came from an Airis draft: the differences the reviewer resolved. */
  resolvedDifferences: z.array(PlaybookDifference),
  submittedBy: z.string(),
  submittedAt: z.string(),
  assignedReviewer: z.string(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
});
export type PlaybookVersionView = z.infer<typeof PlaybookVersionView>;

export const PlaybookSummary = z.object({
  id: z.string(),
  title: z.string(),
  categoryId: z.string(),
  categoryLabel: z.string(),
  scenarioId: z.string(),
  scenarioLabel: z.string(),
  status: GoldCaseStatus,
  revisionPending: z.boolean(),
  /** Approved, but a linked Gold Case was withdrawn: kept out of Agent Assist until a revision is approved. */
  suspended: z.boolean(),
  suspendedReason: z.string().nullable(),
  submittedBy: z.string(),
  approvedBy: z.string().nullable(),
  lastApprovedAt: z.string().nullable(),
  reviewNotes: z.string().nullable(),
  goldCaseIds: z.array(z.string()),
  stepCount: z.number().int(),
  stpCandidateCount: z.number().int(),
  liveVersion: z.number().int().nullable(),
  latestVersion: z.number().int(),
});
export type PlaybookSummary = z.infer<typeof PlaybookSummary>;
export const PlaybookListQuery = z.object({ q: z.string().optional(), categoryId: z.string().optional(), status: GoldCaseStatus.optional() });
export const PlaybookList = z.object({ total: z.number().int().nonnegative(), items: z.array(PlaybookSummary) });
export const PlaybookDetail = PlaybookSummary.extend({
  live: PlaybookVersionView.nullable(),
  pending: PlaybookVersionView.nullable(),
  versions: z.array(PlaybookVersionView),
  linkedGoldCases: z.array(z.object({ id: z.string(), title: z.string(), sourceType: GoldCaseSource, status: GoldCaseStatus })),
  history: z.array(AuditEntry),
  /** Always false: approval publishes agent guidance only. Shown on the page. */
  automationAuthorised: z.literal(false),
});
export type PlaybookDetail = z.infer<typeof PlaybookDetail>;

// ---------- Agent Assist: Agent Brief, opened playbook, Gold Case references, knowledge ----------

/** An approved knowledge article (the source for policy and pricing). Seeded in gold-cases.yaml; read only. */
export const KnowledgeArticleRef = z.object({ id: z.string(), title: z.string(), version: z.number().int(), approvedAt: z.string() });
export type KnowledgeArticleRef = z.infer<typeof KnowledgeArticleRef>;
/** GET /v1/knowledge/{id} (signed in). Only the current approved version is served. */
export const KnowledgeArticle = KnowledgeArticleRef.extend({ owner: z.string(), summary: z.string(), points: z.array(z.string()), scenarioIds: z.array(z.string()), /** Live mode: the line under the title, such as "Sutera Pay policy · Fictional, for the demo". */ caption: z.string().nullable().default(null) });
export type KnowledgeArticle = z.infer<typeof KnowledgeArticle>;

/** A Gold Case reference under an opened playbook. Only approved cases inside the agent's team scope are ever listed. */
export const GoldReference = z.object({
  goldCaseId: z.string(),
  version: z.number().int(),
  title: z.string(),
  sourceType: GoldCaseSource,
  /** "Real Resolved Case · DEMO-102977", "Real QA Reviewed Call · EV-88067" or "Worked Example · Authored, Not a Real Customer Outcome". */
  sourceLabel: z.string(),
  realCase: z.boolean(),
});
export type GoldReference = z.infer<typeof GoldReference>;

export const ChecklistItemState = z.object({
  id: z.string(),
  /** 1, 2, 3 ... across checks then steps, as shown. */
  number: z.number().int().positive(),
  section: z.enum(["verify", "step"]),
  text: z.string(),
  kind: z.enum(["check", "step", "decision"]),
  /** The instruction shown when this is the current step. */
  detail: z.string().nullable(),
  article: KnowledgeArticleRef.nullable(),
  branches: z.array(z.object({ when: z.string(), then: z.string() })),
  /** done shows as Completed; next and confirm as Current Step (confirm: the agent must confirm or choose a path); pending as Pending. */
  status: z.enum(["done", "next", "confirm", "pending"]),
  /** Only system data or the agent completes an item. */
  doneBy: z.enum(["system", "agent"]).nullable(),
  /** e.g. "Identity verified · 3 of 3 checks" or 'In your sent reply: "Asia Roam is RM 38 ..."'. */
  evidence: z.string().nullable(),
  /** customer_said only: what Daisy saw, for the agent to confirm, e.g. 'Customer said: "Please go ahead!"'. Never completes the item. */
  suggestion: z.string().nullable(),
  chosenBranch: z.number().int().nullable(),
  needsAgentConfirmation: z.boolean(),
  /** Where Daisy looks: system (identity_verified, case_opened, agent_said), conversation (customer_said: suggestion, the agent confirms), agent (agent_confirms, decisions). */
  checkSource: z.enum(["conversation", "system", "agent"]),
  stpCandidate: z.boolean(),
});
export type ChecklistItemState = z.infer<typeof ChecklistItemState>;

/**
 * AirisPanel.brief: the Agent Brief. Now / So far / Next, the recommended knowledge article and at most one recommended playbook.
 * Classification: the newest customer message that carries a scenario cue decides; otherwise the handover intent; otherwise none.
 * The recommendation changes only when a newer customer message points to a different scenario, so it does not resurface on every message.
 */
export const AgentBrief = z.object({
  /** e.g. "Tokyo roaming price inquiry": the chat's briefTopics line for the scenario, else the classification label. */
  now: z.string(),
  /** Short done items, e.g. ["Identity verified"]. Empty when nothing is done yet. */
  soFar: z.array(z.string()),
  /** The recommended playbook's current step when one matches; else Airis's next action. */
  next: z.object({ text: z.string(), source: z.enum(["playbook", "airis"]) }).nullable(),
  classification: z
    .object({
      categoryId: z.string(),
      scenarioId: z.string(),
      /** Sentence case, e.g. "Price inquiry". */
      label: z.string(),
      /** strong: a customer message cue or the handover intent. Only strong matches recommend a playbook. */
      strength: z.enum(["strong", "weak"]),
      /** e.g. 'Customer said: "How much is it? I don't want a huge bill."' */
      basis: z.string().nullable(),
    })
    .nullable(),
  article: KnowledgeArticleRef.nullable(),
  /** At most one. null when there is no strong match or no approved, live playbook in the agent's scope. */
  playbook: z
    .object({
      playbookId: z.string(),
      version: z.number().int(),
      title: z.string(),
      /** Approved linked Gold Cases the agent can access. */
      goldCaseCount: z.number().int().nonnegative(),
      progress: z.object({ done: z.number().int(), of: z.number().int() }),
    })
    .nullable(),
  /** "PB-022:v1" while the recommendation stands; the web app marks the row as new only when this changes. */
  recommendationKey: z.string().nullable(),
});
export type AgentBrief = z.infer<typeof AgentBrief>;

/**
 * GET /v1/chats/{id}/playbooks/{playbookId}: the opened playbook for this chat (progress is per chat). 404 when the playbook is not
 * approved, is suspended or is outside the assigned agent's team scope. applies is false when the conversation has moved to another scenario.
 */
export const PlaybookRun = z.object({
  chatId: z.string(),
  playbookId: z.string(),
  version: z.number().int(),
  title: z.string(),
  categoryLabel: z.string(),
  scenarioLabel: z.string(),
  appliesWhen: z.string(),
  applies: z.boolean(),
  /** e.g. "This playbook may no longer apply. Airis now reads the conversation as: Billing question." */
  appliesNote: z.string().nullable(),
  notice: z.string().nullable(),
  items: z.array(ChecklistItemState),
  current: ChecklistItemState.nullable(),
  progress: z.object({ done: z.number().int(), of: z.number().int() }),
  escalateWhen: z.string(),
  closeWhen: z.string(),
  references: z.array(GoldReference),
  /** Always false: playbooks are advisory. */
  automationAuthorised: z.literal(false),
});
export type PlaybookRun = z.infer<typeof PlaybookRun>;

/**
 * GET /v1/chats/{id}/gold-cases/{goldCaseId}: the approved, redacted Gold Case shown inside Airis. 404 "This Gold Case is not available"
 * when it is not approved or not in the assigned agent's team scope. Audited gold_case.viewed.
 */
export const AssistGoldCase = GoldReference.extend({
  categoryLabel: z.string(),
  scenarioLabel: z.string(),
  appliesWhen: z.string(),
  recommendedHandling: z.string(),
  exampleContent: z.string().nullable(),
  highlightedTurns: z.array(GoldTurn),
  approvedBy: z.string(),
  approvedAt: z.string(),
  /** "Use the current approved article for policy and pricing: Japan Roaming: Prices and Charging." */
  policyNote: z.string(),
  article: KnowledgeArticleRef.nullable(),
});
export type AssistGoldCase = z.infer<typeof AssistGoldCase>;

/** POST /v1/chats/{id}/playbook/confirm: the agent confirms an item or picks the path at a decision point. Audited playbook.item_confirmed. */
export const ConfirmPlaybookItem = z.object({ playbookId: z.string(), itemId: z.string(), branch: z.number().int().nonnegative().optional() });
export const ConfirmPlaybookResponse = z.object({ chatId: z.string(), panel: z.lazy(() => AirisPanel), run: PlaybookRun });


// ---------- Reply consolidation: hold routes, settings, dashboard and audit (docs/reply-consolidation.md) ----------

/** POST /v1/chats/{id}/hold/send (Send Now) and POST /v1/chats/{id}/hold/cancel (Edit: the parts go back to the composer). Both audited. */
export const HoldSendResponse = z.object({ chatId: z.string(), message: ChatMessage, messagesAvoided: z.number().int().nonnegative() });
export const HoldCancelResponse = z.object({ chatId: z.string(), parts: z.array(z.string()), composerText: z.string() });

const seconds = (min: number, max: number) => z.number().int().min(min).max(max);
/** GET and PUT /v1/settings/reply-consolidation (each changed key audited settings.updated). REPLY_CONSOLIDATION=off turns every queue off by default. */
export const ReplyConsolidationSettings = z.object({
  greetingMode: z.enum(["warn", "block"]),
  holdSeconds: seconds(3, 30),
  waitingNoteMaxHoldSeconds: seconds(10, 60),
  debounceSeconds: seconds(1, 5),
  exceptions: z.array(z.object({ kind: ExceptionKind, label: z.string(), enabled: z.boolean(), patterns: z.array(z.string().min(1).max(80)).max(40) })),
  queues: z.array(z.object({ queue: z.string(), enabled: z.boolean() })),
  retentionDays: z.number().int().min(30).max(3650),
  devCostRm: z.number().min(0).max(10_000_000),
  runningCostRmPerMonth: z.number().min(0).max(1_000_000),
});
export type ReplyConsolidationSettings = z.infer<typeof ReplyConsolidationSettings>;
export const ReplyConsolidationSettingsUpdate = ReplyConsolidationSettings.partial();

export const WaPeriod = z.enum(["baseline", "pilot", "live"]);
export const WaSender = z.enum(["agent", "airis", "bot"]);
export const BusinessNumber = z.object({ id: z.string(), name: z.string(), number: z.string(), queues: z.array(z.string()) });

/** One month on one business number. Money in RM, rounded to 2 places by the API; the web only formats. */
export const WaMonthNumber = z.object({
  month: z.string(), // "2026-10"
  monthLabel: z.string(), // "Oct 2026"
  period: WaPeriod,
  numberId: z.string(),
  serviceMessages: z.number().int().nonnegative(),
  freeAllowance: z.number().int().nonnegative(),
  freeUsed: z.number().int().nonnegative(),
  charged: z.number().int().nonnegative(),
  chargingActive: z.boolean(),
  metaCostRm: z.number().nonnegative(),
});

/** GET /v1/whatsapp-cost/overview?queue= (optional). */
export const WaOverview = z.object({
  rateRm: z.number(),
  freeAllowance: z.number().int(),
  numbers: z.array(BusinessNumber),
  queues: z.array(z.string()),
  queue: z.string().nullable(),
  months: z.array(z.object({
    month: z.string(),
    monthLabel: z.string(),
    period: WaPeriod,
    conversations: z.number().int().nonnegative(),
    serviceMessages: z.number().int().nonnegative(),
    repliesPerConversation: z.number().nonnegative(),
    avoidableReplies: z.number().int().nonnegative(),
    avoidableRate: z.number().min(0).max(1),
    messagesAvoided: z.number().int().nonnegative(),
    metaCostRm: z.number().nonnegative(),
    metaSavingRm: z.number().nonnegative(),
    llm: z.object({ calls: z.number().int().nonnegative(), cacheHits: z.number().int().nonnegative(), tokensIn: z.number().int().nonnegative(), tokensOut: z.number().int().nonnegative(), tokensCached: z.number().int().nonnegative(), fullHistoryTokensEst: z.number().int().nonnegative(), costRm: z.number().nonnegative(), costPerConversationRm: z.number().nonnegative() }),
    netSavingRm: z.number(),
    byNumber: z.array(WaMonthNumber),
  })),
  simulated: z.literal(true),
});
export type WaOverview = z.infer<typeof WaOverview>;

/** A link to the log rows behind a figure: the web passes it to the log routes as query parameters. */
export const WaDrill = z.object({ log: z.enum(["interventions", "llm-calls", "service-messages"]), query: z.record(z.string()) });

/** GET /v1/whatsapp-cost/roi */
export const WaRoi = z.object({
  fromMonth: z.string(),
  toMonth: z.string(),
  lines: z.array(z.object({ key: z.enum(["messages_avoided", "meta_saving", "llm_spend", "running_cost", "net_monthly", "dev_cost", "net_benefit", "payback", "break_even"]), label: z.string(), value: z.number(), valueLabel: z.string(), drill: WaDrill.nullable() })),
  monthly: z.array(z.object({ month: z.string(), monthLabel: z.string(), messagesAvoided: z.number().int(), metaSavingRm: z.number(), llmSpendRm: z.number(), runningCostRm: z.number(), netRm: z.number() })),
  paybackMonths: z.number().nullable(),
  /** Service messages a month (all numbers) at which the Meta saving covers the LLM and running cost, at the observed avoidable share. Null when nothing is avoided yet. */
  breakEvenMessagesPerMonth: z.number().int().nullable().default(null),
  formula: z.string(),
  simulated: z.literal(true),
});
export type WaRoi = z.infer<typeof WaRoi>;

/** GET /v1/whatsapp-cost/baseline. PUT always returns 409 "The baseline is locked" (audited whatsapp_cost.baseline_change_refused). */
export const WaBaseline = z.object({
  months: z.array(z.string()),
  locked: z.literal(true),
  lockedAt: z.string(),
  lockedBy: z.string(),
  method: z.object({ definition: z.string(), rules: z.array(z.object({ rule: ReplyRule, description: z.string() })), phraseListsSha256: z.string() }),
  figures: z.array(z.object({ month: z.string(), numberId: z.string(), conversations: z.number().int(), serviceMessages: z.number().int(), avoidableReplies: z.number().int(), charged: z.number().int(), potentialSavingRm: z.number() })),
  sha256: z.string(),
});
export type WaBaseline = z.infer<typeof WaBaseline>;

/** GET /v1/whatsapp-cost/reconciliation: our charged count against the simulated BSP invoice. */
export const WaReconciliation = z.object({
  rows: z.array(z.object({
    month: z.string(),
    monthLabel: z.string(),
    numberId: z.string(),
    counted: z.number().int().nonnegative(),
    billed: z.number().int().nonnegative().nullable(),
    billedRm: z.number().nonnegative().nullable(),
    invoiceNo: z.string().nullable(),
    variance: z.number().int().nullable(),
    status: z.enum(["matched", "explained_variance", "unexplained_variance", "not_charged", "invoice_due"]),
    statusLabel: z.string(),
    note: z.string().nullable(),
  })),
  simulated: z.literal(true),
});
export type WaReconciliation = z.infer<typeof WaReconciliation>;

/** GET /v1/whatsapp-cost/interventions?month=&queue=&kind=&rule=&chatId=&page= (50 per page, newest first). */
export const WaInterventionQuery = z.object({ month: z.string().optional(), queue: z.string().optional(), kind: InterventionKind.optional(), rule: ReplyRule.optional(), chatId: z.string().optional(), page: z.coerce.number().int().min(1).default(1) });
export const WaIntervention = z.object({
  id: z.string(), at: z.string(), chatId: z.string(), queue: z.string(), numberId: z.string(),
  actorType: WaSender, actorId: z.string(), kind: InterventionKind, rule: ReplyRule.nullable(),
  originals: z.array(z.string()), finalText: z.string().nullable(), messagesAvoided: z.number().int().nonnegative(),
  live: z.boolean(),
});
export const WaInterventionList = z.object({ total: z.number().int(), page: z.number().int(), pageSize: z.number().int(), items: z.array(WaIntervention) });

/** GET /v1/whatsapp-cost/llm-calls?month=&chatId=&task=&page= (50 per page, newest first). Rows are ai_usage rows. */
export const WaLlmCallQuery = z.object({ month: z.string().optional(), chatId: z.string().optional(), task: z.string().optional(), page: z.coerce.number().int().min(1).default(1) });
export const WaLlmCall = z.object({
  id: z.string(), at: z.string(), chatId: z.string().nullable(), task: z.string(), model: z.string(),
  tokensIn: z.number().int(), tokensOut: z.number().int(), tokensCached: z.number().int(), fullHistoryTokensEst: z.number().int().nullable(),
  cacheHit: z.boolean(), costRm: z.number(),
  /** true for calls made in this demo run; false for the seeded pilot and December history (id prefix use-wa-). */
  live: z.boolean().default(false),
});
export const WaLlmCallList = z.object({ total: z.number().int(), page: z.number().int(), pageSize: z.number().int(), items: z.array(WaLlmCall) });

/** GET /v1/whatsapp-cost/service-messages?month=&numberId=&avoidable=&page= */
export const WaServiceMessageQuery = z.object({ month: z.string().optional(), numberId: z.string().optional(), avoidable: z.enum(["true", "false"]).optional(), page: z.coerce.number().int().min(1).default(1) });
export const WaServiceMessage = z.object({ id: z.string(), at: z.string(), month: z.string(), numberId: z.string(), queue: z.string(), conversationId: z.string(), sender: WaSender, text: z.string(), avoidableRule: ReplyRule.nullable(), charged: z.boolean() });
export const WaServiceMessageList = z.object({ total: z.number().int(), page: z.number().int(), pageSize: z.number().int(), items: z.array(WaServiceMessage) });

/** GET /v1/whatsapp-cost/export/{interventions|llm-calls|service-messages|roi}.csv: text/csv with a header row, same filters as the lists. Audited whatsapp_cost.exported. */
export const WaExportKind = z.enum(["interventions", "llm-calls", "service-messages", "roi"]);

// =====================================================================================
// Articulator AI: Writing for the Customer (docs/articulator.md section 3). Additive only.
// =====================================================================================

export const ArticulatorStyle = z.enum(["simpler", "warmer", "shorter", "bm"]);
export type ArticulatorStyle = z.infer<typeof ArticulatorStyle>;
export const ArticulatorFit = z.enum(["easy", "bit_technical", "hard"]);
export type ArticulatorFit = z.infer<typeof ArticulatorFit>;
export const ReaderVerdict = z.enum(["understood", "not_understood"]);
export type ReaderVerdict = z.infer<typeof ReaderVerdict>;

/**
 * POST /v1/chats/{id}/messages/check gains this. label is Title Case ("Hard to Follow for Mei Ling"); note is sentence case.
 * draftHash identifies the draft text for Keep Mine. No text names the customer by a pronoun.
 */
export const ArticulatorCheck = z.object({
  fit: ArticulatorFit,
  label: z.string(),
  hardWords: z.array(z.string()),
  note: z.string(),
  draftHash: z.string(),
  versions: z.array(z.object({ style: ArticulatorStyle, text: z.string() })),
  recommended: ArticulatorStyle.nullable(),
});
export type ArticulatorCheck = z.infer<typeof ArticulatorCheck>;

/** POST /v1/chats/{id}/messages: the version the agent used. explain is the Explain Simply text of a hint. */
export const ArticulatedSend = z.object({ style: z.enum(["simpler", "warmer", "shorter", "bm", "explain", "articulate"]) });
export type ArticulatedSend = z.infer<typeof ArticulatedSend>;

/** POST /v1/chats/{id}/articulator/keep: Keep Mine. */
export const ArticulatorKeep = z.object({ draftHash: z.string().min(1).max(64) });
export const ArticulatorKeepResponse = z.object({ ok: z.literal(true) });

/** POST /v1/chats/{id}/waiting: the agent says whose turn it is. setAt is null when the request matched the last-message rule and cleared the switch. */
export const SetWaiting = z.object({ waitingOn: z.enum(["agent", "customer"]) });
export const SetWaitingResponse = z.object({ chatId: z.string(), waitingOn: z.enum(["agent", "customer"]), waitingSince: z.string().nullable(), setAt: z.string().nullable() });
export type SetWaiting = z.infer<typeof SetWaiting>;

/** On a customer message that shows confusion. explain is the text Explain Simply puts in the reply box. */
export const ArticulatorHint = z.object({ term: z.string().nullable(), text: z.string(), explain: z.string() });
export type ArticulatorHint = z.infer<typeof ArticulatorHint>;

/** AirisPanel.reader: how this customer reads. Every label and line comes from articulator.yaml. */
export const ReaderProfile = z.object({
  /** The displayed name without its last initial ("Mei Ling"), or "the Customer" for a masked name. */
  name: z.string(),
  words: z.object({
    level: z.enum(["very_simple", "everyday", "technical"]),
    label: z.string(),
    advice: z.string(),
    /** Set after a lowering: at is an ISO time; note is the amber line under the card. */
    lowered: z.object({ at: z.string(), quote: z.string(), note: z.string() }).nullable(),
  }),
  length: z.object({ label: z.string(), advice: z.string() }),
  /** Null when the chat has no emotion Airis has advice for. */
  mood: z.object({ label: z.string(), advice: z.string() }).nullable(),
  language: z.string(),
  /** The customer's messages Airis read, leaving out identity answers. */
  fromMessages: z.number().int().nonnegative(),
  /** Agent messages with a verdict: yes of them were understood. The footer is left out when of is 0. */
  understood: z.object({ yes: z.number().int().nonnegative(), of: z.number().int().nonnegative() }),
});
export type ReaderProfile = z.infer<typeof ReaderProfile>;

/** GET /v1/simulator/chats/{id}/articulator-turn (Simulator mode only; 403 in Live Production). Changes nothing. */
export const SimulatorArticulatorTurn = z.discriminatedUnion("action", [z.object({ action: z.literal("confused"), text: z.string() }), z.object({ action: z.literal("none") })]);

/** GET /v1/quality/articulator: today's counts, from audit_events. */
export const ArticulatorQuality = z.object({
  /** The day counted, YYYY-MM-DD in Malaysia time. */
  date: z.string(),
  flagged: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  kept: z.number().int().nonnegative(),
  understood: z.number().int().nonnegative(),
  notUnderstood: z.number().int().nonnegative(),
  explained: z.number().int().nonnegative(),
  /** Articulate button requests (articulator.articulated). */
  articulated: z.number().int().nonnegative().default(0),
});
export type ArticulatorQuality = z.infer<typeof ArticulatorQuality>;

// ---------- Articulate: rewrite a reply on demand (docs/articulate-button.md section 4) ----------

export const ArticulateLanguage = z.enum(["en", "bm", "zh"]);
export type ArticulateLanguage = z.infer<typeof ArticulateLanguage>;
export const ArticulateTone = z.enum(["empathetic", "supportive", "assertive"]);
export type ArticulateTone = z.infer<typeof ArticulateTone>;
/** The same ids as the reader levels: very_simple is shown as Non-Technical. */
export const ArticulateLevel = z.enum(["very_simple", "everyday", "technical"]);
export type ArticulateLevel = z.infer<typeof ArticulateLevel>;
export const ArticulateOptions = z.object({ language: ArticulateLanguage, tone: ArticulateTone, level: ArticulateLevel });
export type ArticulateOptions = z.infer<typeof ArticulateOptions>;

/** POST /v1/chats/{id}/articulator/articulate. A missing choice takes Airis's first choice for this reader. */
export const ArticulateRequest = z.object({ text: z.string().min(1).max(4000), language: ArticulateLanguage.optional(), tone: ArticulateTone.optional(), level: ArticulateLevel.optional() });
export type ArticulateRequest = z.infer<typeof ArticulateRequest>;

const Choice = <T extends z.ZodTypeAny>(id: T) => z.object({ id, label: z.string() });
/**
 * The rewrite and everything the panel shows. Every label and line comes from articulate.yaml. text is null when the offline rules cannot
 * translate the draft; note then says why. by says who wrote it: the chat's real provider, or the rules (Mock or offline).
 */
export const ArticulateResponse = z.object({
  chatId: z.string(),
  draftHash: z.string(),
  options: ArticulateOptions,
  defaults: ArticulateOptions,
  choices: z.object({ language: z.array(Choice(ArticulateLanguage)), tone: z.array(Choice(ArticulateTone)), level: z.array(Choice(ArticulateLevel)) }),
  /** The draft's language, by the rules. */
  from: ArticulateLanguage,
  /** "Mandarin · Empathetic · Non-Technical". */
  label: z.string(),
  /** "Rewrite this reply for Mei Ling." */
  title: z.string(),
  /** The tone and level hint, sentence case. */
  hint: z.string(),
  text: z.string().nullable(),
  note: z.string().nullable(),
  by: z.enum(["model", "rules"]),
});
export type ArticulateResponse = z.infer<typeof ArticulateResponse>;

// ---------- Chat Audit Trail (docs/next-step-audit-trail.md section 3) ----------

/** One Airis decision on a chat, read from audit_events. Nothing here is invented: checkedBy is null when no rule or model check is recorded. */
export const AuditTrailRow = z.object({
  id: z.string(),
  /** ISO time. The web formats it like the thread. */
  at: z.string(),
  actor: z.string(),
  decision: z.string(),
  checkedBy: z.string().nullable(),
  outcome: z.string(),
  tone: z.enum(["ok", "warn", "stop", "info"]),
});
export type AuditTrailRow = z.infer<typeof AuditTrailRow>;
/** GET /v1/chats/{id}/audit: newest first, at most 60 rows. Reading it writes no audit row. */
export const ChatAuditTrail = z.object({ chatId: z.string(), rows: z.array(AuditTrailRow).max(60) });
export type ChatAuditTrail = z.infer<typeof ChatAuditTrail>;

// ---------- channel accounts and the common inbound message (docs/channels.md) ----------
/** What a channel account connects: a WhatsApp number, a mailbox, a web form or a live chat widget. Social comes later. */
export const ChannelAccountType = z.enum(["whatsapp", "email", "web_form", "live_chat"]);
export type ChannelAccountType = z.infer<typeof ChannelAccountType>;
/** Which adapter handles a WhatsApp account. "simulator" is the demo; "meta_cloud" is Meta direct; "ada" is the BSP ADA (needs its API docs). */
export const WhatsAppProvider = z.enum(["simulator", "meta_cloud", "ada"]);
export type WhatsAppProvider = z.infer<typeof WhatsAppProvider>;
/**
 * How a web form customer is reached back: the id of a registered reply-capable connector. It is a slug, not a fixed list,
 * so a new connector (LINE, KakaoTalk, Telegram and so on) becomes available to forms as soon as it is registered.
 * The API checks that the id is registered, enabled and offered by that form.
 */
export const ReplyChannel = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/);
export type ReplyChannel = z.infer<typeof ReplyChannel>;
/** The built-in connectors that can reach a customer back. Connectors added later register their own id and address kind. */
export const BUILT_IN_REPLY_CHANNELS = ["whatsapp", "email", "sms", "voice_call"] as const;
/** What the customer types for each reply channel: an email address, a phone number, or a handle or id (LINE, KakaoTalk and similar). Unknown ids use "handle". */
export const REPLY_ADDRESS_KIND: Record<string, "email" | "phone" | "handle"> = { whatsapp: "phone", email: "email", sms: "phone", voice_call: "phone" };
/** One field of a web form. Each field is saved as data on the ticket, so the agent sees a tidy case, not an email blob. */
export const WebFormField = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), label: z.string().min(1).max(80), required: z.boolean(), kind: z.enum(["text", "long_text", "email", "phone", "choice"]), choices: z.array(z.string().min(1).max(80)).max(20).optional() });
export type WebFormField = z.infer<typeof WebFormField>;
/**
 * A configured channel account. Secrets (tokens, passwords) are never part of this shape: they live in `.env`
 * or the secret store and are referenced by `secretRef`. Each inbound message carries its account id, and each
 * reply leaves through the same account.
 */
export const ChannelAccount = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/),
    type: ChannelAccountType,
    label: z.string().min(1).max(80),
    enabled: z.boolean(),
    /** The queue chats from this account land in. */
    queue: z.string().min(1).max(60),
    /** whatsapp only. */
    provider: WhatsAppProvider.optional(),
    /** whatsapp: the business number in digits. email: the mailbox address. */
    address: z.string().min(3).max(200).optional(),
    /** Name of the secret that holds this account's credentials. Never the secret itself. */
    secretRef: z.string().min(1).max(80).optional(),
    /** email only: how the mailbox is read and sent from. */
    mailbox: z.object({ imapHost: z.string().min(1), imapPort: z.number().int().min(1).max(65535), smtpHost: z.string().min(1), smtpPort: z.number().int().min(1).max(65535) }).optional(),
    /** web_form only: the fields the form collects. The form posts straight into Daisy and creates the chat. */
    fields: z.array(WebFormField).min(1).max(30).optional(),
    /** web_form only: the reply channels this form offers. The customer must choose one of them. */
    replyChannels: z.array(ReplyChannel).min(1).max(20).optional(),
    /** web_form only: the channels offered for notifications. When left out, the form offers its reply channels. */
    notifyChannels: z.array(ReplyChannel).min(1).max(20).optional(),
  })
  .superRefine((a, ctx) => {
    const need = (ok: boolean, path: string, message: string) => ok || ctx.addIssue({ code: "custom", path: [path], message });
    if (a.type === "whatsapp") {
      need(!!a.provider, "provider", "A WhatsApp account needs a provider");
      need(!!a.address, "address", "A WhatsApp account needs its number");
    }
    if (a.type === "email") {
      need(!!a.address, "address", "An email account needs its mailbox address");
      need(!!a.mailbox, "mailbox", "An email account needs its mailbox settings");
    }
    if (a.type === "web_form") {
      need(!!a.fields?.length, "fields", "A web form needs at least one field");
      need(!!a.replyChannels?.length, "replyChannels", "A web form must offer at least one way to reach the customer back");
    }
  });
export type ChannelAccount = z.infer<typeof ChannelAccount>;
/**
 * The one shape every channel turns an inbound message into. The workbench and Airis only ever see this.
 * `sender.address` is the phone digits, the email address or the form's contact field; the customer is
 * found or created from it, so an unknown sender opens a new customer instead of being refused.
 */
export const InboundMessage = z.object({
  accountId: z.string(),
  channel: ChannelAccountType,
  /** The provider's own message id, used to drop duplicates. */
  externalId: z.string().min(1),
  receivedAt: z.string(),
  sender: z.object({ address: z.string().min(1), name: z.string().optional() }),
  text: z.string().max(10000),
  /** email: the Message-ID and In-Reply-To headers, so replies stay in one thread. */
  thread: z.object({ messageId: z.string(), inReplyTo: z.string().optional() }).optional(),
  /** web_form: each answer by field key. */
  fields: z.record(z.string(), z.string()).optional(),
  attachments: z.array(z.object({ name: z.string(), mime: z.string(), bytes: z.number().int().min(0) })).max(20).optional(),
});
export type InboundMessage = z.infer<typeof InboundMessage>;

/** Why a contact detail is not valid for a reply or notification channel, or null when it is. Phone and email use a format check; ids for other connectors (LINE, KakaoTalk) only need to be present. */
export function contactProblem(channel: string, address: string): string | null {
  const kind = REPLY_ADDRESS_KIND[channel] ?? "handle";
  if (kind === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? null : "Enter a valid email address";
  if (kind === "phone") return /^\+?[0-9][0-9 \-]{6,18}$/.test(address) ? null : "Enter a valid phone number";
  return address.trim().length >= 2 ? null : "Enter your contact id for that channel";
}
/** Channels that ring the customer. They can be offered as a reply channel but never for notifications, which are messages only. */
export const VOICE_REPLY_CHANNELS: readonly string[] = ["voice_call"];
/** One way the customer wants to be notified (case received, update, resolved, survey). It can differ from the reply channel and can be several. */
export const NotifyPreference = z.object({ channel: ReplyChannel, address: z.string().min(2).max(200) }).superRefine((n, ctx) => {
  if (VOICE_REPLY_CHANNELS.includes(n.channel)) ctx.addIssue({ code: "custom", path: ["channel"], message: "Notifications are sent as messages, not calls" });
  const problem = contactProblem(n.channel, n.address);
  if (problem) ctx.addIssue({ code: "custom", path: ["address"], message: problem });
});
export type NotifyPreference = z.infer<typeof NotifyPreference>;
/**
 * What a web form posts into Daisy. The customer must always choose how to be reached back (there is no "no preference"),
 * and give the matching contact detail and their consent to be contacted that way (PDPA). The channel must be one the form offers.
 */
export const WebFormSubmission = z
  .object({
    accountId: z.string(),
    answers: z.record(z.string(), z.string()),
    replyChannel: ReplyChannel,
    /** Email address for email, phone number for whatsapp, sms and voice_call, or the customer's id for connectors such as LINE or KakaoTalk. */
    replyAddress: z.string().min(3).max(200),
    /** How the customer wants to be notified. At least one is required; the form can pre-fill it from the reply channel ("same as above"). */
    notifyVia: z.array(NotifyPreference).min(1).max(4),
    consentToContact: z.literal(true),
  })
  .superRefine((f, ctx) => {
    const problem = contactProblem(f.replyChannel, f.replyAddress);
    if (problem) ctx.addIssue({ code: "custom", path: ["replyAddress"], message: problem });
  });
export type WebFormSubmission = z.infer<typeof WebFormSubmission>;

// ---------- customer verification rules (docs/channels.md) ----------
/** Where the reference value to compare against comes from. "agent" means the agent checks by hand in the console. */
export const VerificationSource = z.enum(["api", "rpa", "agent"]);
export type VerificationSource = z.infer<typeof VerificationSource>;
/**
 * How a customer's answer is compared with the reference value. Every part is the client's choice, per flow.
 * mode full: the whole value. first or last: only that many characters at the start or end (for example last 4 of an ID,
 * first 6 of a card), and count says how many. The API or RPA result is cut to the same part before comparing.
 */
export const VerificationMatch = z
  .object({
    mode: z.enum(["full", "first", "last"]),
    count: z.number().int().min(1).max(40).optional(),
    /** true: capital and small letters must match exactly. */
    caseSensitive: z.boolean(),
    /** require: symbols such as ' - / . @ must be typed as stored. ignore: they are dropped from both sides before comparing. */
    symbols: z.enum(["require", "ignore"]),
    /** require: spaces count. ignore: they are dropped from both sides. */
    spaces: z.enum(["require", "ignore"]),
    /** ignore: letters with accents match their plain letters. */
    accents: z.enum(["require", "ignore"]),
  })
  .superRefine((m, ctx) => {
    if (m.mode !== "full" && m.count === undefined) ctx.addIssue({ code: "custom", path: ["count"], message: "Say how many characters to compare" });
    if (m.mode === "full" && m.count !== undefined) ctx.addIssue({ code: "custom", path: ["count"], message: "A full match takes no count" });
  });
export type VerificationMatch = z.infer<typeof VerificationMatch>;

// ---------- attachment processing policy (docs/channels.md) ----------
/** Where an attachment may be read: only inside the client's own environment, local first with an optional external fallback, or an external AI provider. */
export const AttachmentRoute = z.enum(["local_only", "local_first", "external_only"]);
export type AttachmentRoute = z.infer<typeof AttachmentRoute>;
/** What the flow wants done with an attachment. */
export const AttachmentTask = z.enum(["malware_scan", "read_text", "classify", "extract_fields", "summarise", "check_validity"]);
export type AttachmentTask = z.infer<typeof AttachmentTask>;
/**
 * Set per flow (a client default can sit above it). Endpoint and provider are named secrets, never addresses or keys.
 * piiAlwaysLocal: an attachment found to hold personal data stays local whatever the route says.
 */
export const AttachmentPolicy = z
  .object({
    route: AttachmentRoute,
    tasks: z.array(AttachmentTask).min(1).max(6),
    piiAlwaysLocal: z.boolean(),
    /** local_first only: may a failed or busy local run go to the external provider? Never for attachments with personal data when piiAlwaysLocal is on. */
    fallbackToExternal: z.boolean().optional(),
    localEndpointRef: z.string().min(1).max(80).optional(),
    externalProviderRef: z.string().min(1).max(80).optional(),
    maxBytes: z.number().int().min(1).max(100_000_000),
    allowedMimes: z.array(z.string().min(3).max(100)).min(1).max(40),
  })
  .superRefine((p, ctx) => {
    const need = (ok: boolean, path: string, message: string) => ok || ctx.addIssue({ code: "custom", path: [path], message });
    if (p.route !== "external_only") need(!!p.localEndpointRef, "localEndpointRef", "A local route needs the local AI endpoint");
    if (p.route === "external_only" || (p.route === "local_first" && p.fallbackToExternal)) need(!!p.externalProviderRef, "externalProviderRef", "An external route needs the external provider");
    if (p.route === "local_only") need(!p.externalProviderRef && !p.fallbackToExternal, "route", "A local-only route cannot name an external provider");
  });
export type AttachmentPolicy = z.infer<typeof AttachmentPolicy>;
/** What comes back into the flow and the case. Which route did the work is always recorded. */
export const AttachmentResult = z.object({
  attachmentId: z.string(),
  task: AttachmentTask,
  routeUsed: z.enum(["local", "external"]),
  status: z.enum(["done", "failed", "needs_human"]),
  /** Extracted fields or a summary, as text values the flow can use. */
  output: z.record(z.string(), z.string()),
  confidence: z.number().min(0).max(1).nullable(),
  piiFound: z.boolean(),
});
export type AttachmentResult = z.infer<typeof AttachmentResult>;

// ---------- data warden node (docs/channels.md) ----------
/** What kind of content is about to be sent to an AI. Masking works on text; images and files cannot be reliably masked. */
export const ContentKind = z.enum(["text", "image", "file"]);
export type ContentKind = z.infer<typeof ContentKind>;
/** Where the data warden sends content. */
export const DataWardenRoute = z.enum(["local", "external", "block", "hold_for_human"]);
export type DataWardenRoute = z.infer<typeof DataWardenRoute>;
export const BuiltInPattern = z.enum(["nric", "passport", "phone", "email", "card_number", "bank_account", "address", "person_name", "date_of_birth"]);
export type BuiltInPattern = z.infer<typeof BuiltInPattern>;
/** One thing to mask in text: a built-in kind, or the client's own regular expression. The replacement is a token such as [NRIC_1] so the answer can be put back. */
export const MaskingPattern = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    label: z.string().min(1).max(60),
    builtIn: BuiltInPattern.optional(),
    regex: z.string().min(1).max(200).optional(),
    token: z.string().regex(/^[A-Z][A-Z0-9_]{1,19}$/),
  })
  .superRefine((p, ctx) => {
    if (!p.builtIn && !p.regex) ctx.addIssue({ code: "custom", path: ["builtIn"], message: "Pick a built-in kind or give a pattern" });
    if (p.builtIn && p.regex) ctx.addIssue({ code: "custom", path: ["regex"], message: "Use either a built-in kind or a pattern, not both" });
    if (p.regex) {
      try {
        new RegExp(p.regex);
      } catch {
        ctx.addIssue({ code: "custom", path: ["regex"], message: "That pattern is not valid" });
      }
    }
  });
export type MaskingPattern = z.infer<typeof MaskingPattern>;
/** First matching rule wins. Leaving a field out of "when" means any. */
export const DataWardenRule = z.object({
  when: z.object({ contentKind: z.array(ContentKind).min(1).optional(), piiFound: z.boolean().optional(), labels: z.array(z.string().min(1).max(40)).max(10).optional() }),
  send: DataWardenRoute,
});
export type DataWardenRule = z.infer<typeof DataWardenRule>;
/**
 * The data warden node, placed in a flow where content may go to an AI. It decides where content goes, masks text when masking
 * is mandatory, and always raises a warning when content that cannot be masked is going to an external provider.
 * guidancePrompt is plain text the client writes for the local model that finds what else to mask and how to treat the content;
 * it is never run as code. Client scripts are not accepted in version 1.
 */
export const DataWardenConfig = z
  .object({
    rules: z.array(DataWardenRule).max(20),
    defaultRoute: DataWardenRoute,
    masking: z.object({ mandatory: z.boolean(), patterns: z.array(MaskingPattern).max(30), guidancePrompt: z.string().max(4000).optional() }),
    /** What to do when masking is mandatory and the content is an image or file bound for an external provider. */
    onUnmaskable: z.enum(["force_local", "block", "hold_for_human", "warn_and_allow"]),
    /** Required with warn_and_allow: the client accepts that unmasked content leaves for the external provider. */
    acknowledgeRisk: z.boolean().optional(),
  })
  .superRefine((c, ctx) => {
    if (c.masking.mandatory && c.masking.patterns.length === 0) ctx.addIssue({ code: "custom", path: ["masking", "patterns"], message: "Mandatory masking needs at least one thing to mask" });
    if (c.onUnmaskable === "warn_and_allow" && c.acknowledgeRisk !== true) ctx.addIssue({ code: "custom", path: ["acknowledgeRisk"], message: "Confirm that unmasked content may leave for the external provider" });
  });
export type DataWardenConfig = z.infer<typeof DataWardenConfig>;
/** What the data warden decided for one item. Counts only, never the masked values. */
export const DataWardenDecision = z.object({
  route: DataWardenRoute,
  contentKind: ContentKind,
  masked: z.boolean(),
  maskedCounts: z.record(z.string(), z.number().int().min(0)),
  warnings: z.array(z.object({ code: z.enum(["unmaskable_to_external", "pii_found_unmasked", "masking_failed"]), message: z.string() })),
  reason: z.string(),
});
export type DataWardenDecision = z.infer<typeof DataWardenDecision>;
