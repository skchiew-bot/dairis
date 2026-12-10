import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * Airis demo schema. Personal fields are stored masked; the *_full columns are read only
 * through POST /v1/chats/{id}/reveal, which writes audit_events.
 * Keep in step with DDL in ./ddl.ts (a test checks both).
 */
export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  team: text("team").notNull(),
  status: text("status", { enum: ["available", "offline"] }).notNull(),
  statusSince: text("status_since").notNull(),
  /** Live mode: the agent's Available status in the e-wallet world, kept apart from the Simulator status above. */
  liveStatus: text("live_status", { enum: ["available", "offline"] }).notNull().default("offline"),
  liveStatusSince: text("live_status_since").notNull().default(""),
  maxSlots: integer("max_slots").notNull(),
  /** Gold Cases: the person's role label and permissions (JSON array of gold_case.submit / gold_case.review). */
  role: text("role").notNull().default("Agent"),
  permissions: text("permissions").notNull().default("[]"),
});

export const customers = sqliteTable("customers", {
  id: text("id").primaryKey(),
  nameMasked: text("name_masked").notNull(),
  nameFull: text("name_full").notNull(),
  nricMasked: text("nric_masked").notNull(),
  nricFull: text("nric_full").notNull(),
  phoneMasked: text("phone_masked").notNull(),
  phoneFull: text("phone_full").notNull(),
  account: text("account").notNull(),
  address: text("address"),
  /** Multiple inquiries (docs/multi-inquiry.md section 2). All simulated: KM- and 8 digits, @example.com, K0000 and 4 digits. */
  accountNo: text("account_no"),
  email: text("email"),
  passportMasked: text("passport_masked"),
  passportFull: text("passport_full"),
});

export const tickets = sqliteTable("tickets", {
  id: text("id").primaryKey(),
  customerId: text("customer_id").notNull().references(() => customers.id),
  status: text("status", { enum: ["open", "resolved", "disputed"] }).notNull(),
  category: text("category").notNull(),
  assignedTo: text("assigned_to"),
  openedAt: text("opened_at").notNull(),
  closedAt: text("closed_at"),
});

export const contacts = sqliteTable("contacts", {
  id: text("id").primaryKey(),
  customerId: text("customer_id").notNull().references(() => customers.id),
  channel: text("channel").notNull(),
  startedAt: text("started_at").notNull(),
  summary: text("summary").notNull(),
  ticketId: text("ticket_id"),
});

export const chats = sqliteTable("chats", {
  id: text("id").primaryKey(),
  customerId: text("customer_id").notNull().references(() => customers.id),
  agentId: text("agent_id").references(() => agents.id),
  scenarioId: text("scenario_id").notNull(),
  /** telco (the scripted Kirana Mobile demo) or ewallet (Live mode, Sutera Pay). Each session serves one world only. */
  world: text("world", { enum: ["telco", "ewallet"] }).notNull().default("telco"),
  /** The channel the interaction arrived on (docs/agent-activity.md section 7). Set when the chat is created. */
  channel: text("channel", { enum: ["whatsapp", "live_chat", "email"] }).notNull().default("whatsapp"),
  section: text("section", { enum: ["pulse", "active", "warm", "ended"] }).notNull(),
  step: integer("step").notNull(),
  verified: integer("verified", { mode: "boolean" }).notNull(),
  emotion: text("emotion"),
  closeReason: text("close_reason"),
  caseAction: text("case_action"),
  /** Step-engine bookkeeping as JSON (replies seen, verification progress, warnings, cached suggestion). Written only by the API's step engine. */
  state: text("state").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id),
  sender: text("sender", { enum: ["customer", "agent", "airis"] }).notNull(),
  text: text("text").notNull(),
  tag: text("tag"),
  checkResult: text("check_result"),
  sentAt: text("sent_at").notNull(),
  /** The inquiry (2 and up) this message belongs to. Null means the chat in general, or inquiry 1 with no other inquiry added. */
  inquiry: integer("inquiry"),
});

/**
 * Inquiries added to a chat (docs/multi-inquiry.md section 2). Inquiry 1 is not stored: it is read from chats and the scenario.
 * verify_passed counts identity-check answers (tokens only, never the answers).
 */
export const chatInquiries = sqliteTable("chat_inquiries", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id),
  number: integer("number").notNull(),
  customerId: text("customer_id").notNull().references(() => customers.id),
  topic: text("topic").notNull(),
  relation: text("relation", { enum: ["same_owner", "third_party"] }).notNull(),
  sourceMessageId: text("source_message_id"),
  verifyRequested: integer("verify_requested", { mode: "boolean" }).notNull().default(false),
  verifyPassed: integer("verify_passed").notNull().default(0),
  verified: integer("verified", { mode: "boolean" }).notNull().default(false),
  authorisation: text("authorisation", { enum: ["not_needed", "requested", "granted"] }).notNull().default("not_needed"),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
});

export const interventions = sqliteTable("interventions", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id),
  kind: text("kind", { enum: ["message_block", "abuse_warning", "policy_close"] }).notNull(),
  number: integer("number"),
  original: text("original"),
  rewrite: text("rewrite"),
  at: text("at").notNull(),
});

export const incidents = sqliteTable("incidents", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id),
  kind: text("kind").notNull(),
  supervisorAlerted: integer("supervisor_alerted", { mode: "boolean" }).notNull(),
  evidenceRef: text("evidence_ref"),
  at: text("at").notNull(),
});

export const surveys = sqliteTable("surveys", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id").notNull(),
  customerId: text("customer_id").notNull().references(() => customers.id),
  status: text("status", { enum: ["held", "sent", "replied"] }).notNull(),
  heldReason: text("held_reason"),
  sentAt: text("sent_at"),
  score: integer("score"),
  replyText: text("reply_text"),
  sentiment: text("sentiment"),
  themes: text("themes"),
  effort: text("effort"),
  /** When the reply was read from the mailbox, and its Mailpit message id. */
  repliedAt: text("replied_at"),
  replyMessageId: text("reply_message_id"),
  /** Message-ID of the survey email as sent; sendError is set when Mailpit was unreachable (the row stays "sent"). */
  messageId: text("message_id"),
  sendError: text("send_error"),
});

export const evaluations = sqliteTable("evaluations", {
  id: text("id").primaryKey(),
  source: text("source", { enum: ["survey", "post_call", "live"] }).notNull(),
  surveyId: text("survey_id"),
  agentName: text("agent_name"),
  channel: text("channel").notNull(),
  finding: text("finding").notNull(),
  rationale: text("rationale").notNull(),
  evidence: text("evidence").notNull(),
  rubricVersion: text("rubric_version").notNull(),
  modelVersion: text("model_version").notNull(),
  confidence: real("confidence").notNull(),
  route: text("route", { enum: ["distilled_only", "reference_model", "human_reviewer"] }).notNull(),
  recommendation: text("recommendation"),
  risk: text("risk", { enum: ["low", "high"] }).notNull(),
  approvedBy: text("approved_by"),
  approvedAt: text("approved_at"),
  /** Set for source "live" (the chat that was evaluated). */
  chatId: text("chat_id"),
  /** JSON array of the escalation stages (stage, model, confidence, outcome) for this evaluation. */
  stages: text("stages"),
  createdAt: text("created_at").notNull(),
});

export const reviews = sqliteTable("reviews", {
  id: text("id").primaryKey(),
  evaluationId: text("evaluation_id").notNull().references(() => evaluations.id),
  reviewer: text("reviewer").notNull(),
  outcome: text("outcome", { enum: ["upheld", "overridden"] }).notNull(),
  reason: text("reason"),
  rubricChange: text("rubric_change"),
  knowledgeChange: text("knowledge_change"),
  at: text("at").notNull(),
});

/** What a review created: a coaching item, rubric proposal, calibration case or knowledge update. */
export const reviewFollowups = sqliteTable("review_followups", {
  id: text("id").primaryKey(),
  evaluationId: text("evaluation_id").notNull().references(() => evaluations.id),
  reviewId: text("review_id").notNull().references(() => reviews.id),
  kind: text("kind", { enum: ["coaching", "rubric_proposal", "calibration_case", "knowledge_update"] }).notNull(),
  text: text("text").notNull(),
  at: text("at").notNull(),
});

export const aiUsage = sqliteTable("ai_usage", {
  id: text("id").primaryKey(),
  evaluationId: text("evaluation_id"),
  task: text("task").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  tokensIn: integer("tokens_in").notNull(),
  tokensOut: integer("tokens_out").notNull(),
  transcriptionMin: real("transcription_min").notNull(),
  costRm: real("cost_rm").notNull(),
  at: text("at").notNull(),
  /** Reply consolidation (docs/reply-consolidation.md section 5): the chat or conversation the call served, cached input tokens (priced at 10% of input), the estimated size of the full history, and whether the call was served from the cache (no model call). */
  chatId: text("chat_id"),
  tokensCached: integer("tokens_cached").notNull().default(0),
  fullHistoryTokensEst: integer("full_history_tokens_est"),
  cacheHit: integer("cache_hit", { mode: "boolean" }).notNull().default(false),
  /** Governance (docs/behavioral-intelligence.md section 10): the request that caused the call, the prompt version and the call's latency. */
  correlationId: text("correlation_id"),
  promptVersion: text("prompt_version"),
  latencyMs: integer("latency_ms"),
});

/**
 * Raw focus signals from the Workbench and Agent Monitoring (docs/agent-activity.md section 3). Append only.
 * Focus sessions, effort and struggle are worked out from these rows by the API; nothing derived is stored.
 * Never holds content: only that input happened, never what was typed.
 */
export const focusSignals = sqliteTable("focus_signals", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull(),
  tabId: text("tab_id").notNull(),
  surface: text("surface", { enum: ["workbench", "monitoring"] }).notNull(),
  world: text("world", { enum: ["telco", "ewallet"] }).notNull(),
  kind: text("kind").notNull(),
  chatId: text("chat_id"),
  /** Browser time after clamping. */
  at: text("at").notNull(),
  receivedAt: text("received_at").notNull(),
});

export const auditEvents = sqliteTable("audit_events", {
  id: text("id").primaryKey(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  target: text("target"),
  payload: text("payload"),
  at: text("at").notNull(),
  /** The x-correlation-id of the request that wrote the row (docs/behavioral-intelligence.md section 10). */
  correlationId: text("correlation_id"),
});

/** Display settings the administrator can change (key/value). Seeded with blinkEnabled = true; apiActivityVisible and turnArrowsAnimated are read as false and true until saved. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// ---------- Gold Case Management and Playbooks (docs/gold-cases.md section 3) ----------
const GOLD_STATUS = ["pending_review", "approved", "returned", "withdrawn"] as const;
const VERSION_STATUS = ["pending_review", "approved", "returned", "superseded", "withdrawn"] as const;

export const goldCases = sqliteTable("gold_cases", {
  id: text("id").primaryKey(),
  sourceType: text("source_type", { enum: ["qa_interaction", "resolved_case", "authored_example"] }).notNull(),
  sourceRef: text("source_ref"),
  status: text("status", { enum: GOLD_STATUS }).notNull(),
  liveVersion: integer("live_version"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
});

export const goldCaseVersions = sqliteTable(
  "gold_case_versions",
  {
    id: text("id").primaryKey(),
    goldCaseId: text("gold_case_id").notNull().references(() => goldCases.id),
    version: integer("version").notNull(),
    status: text("status", { enum: VERSION_STATUS }).notNull(),
    /** JSON: GoldCaseContent without identifiersRemoved. */
    content: text("content").notNull(),
    /** JSON: snapshot of the highlighted turns, copied at submission. */
    highlightedTurns: text("highlighted_turns").notNull().default("[]"),
    /** JSON: GoldEvidence (QA score and the QA reviewer's notes). */
    evidence: text("evidence").notNull(),
    submittedBy: text("submitted_by").notNull(),
    submittedAt: text("submitted_at").notNull(),
    assignedReviewer: text("assigned_reviewer").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
    decisionNote: text("decision_note"),
  },
  (t) => [uniqueIndex("gold_case_versions_unique").on(t.goldCaseId, t.version)],
);

export const playbooks = sqliteTable("playbooks", {
  id: text("id").primaryKey(),
  status: text("status", { enum: GOLD_STATUS }).notNull(),
  liveVersion: integer("live_version"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
});

export const playbookVersions = sqliteTable(
  "playbook_versions",
  {
    id: text("id").primaryKey(),
    playbookId: text("playbook_id").notNull().references(() => playbooks.id),
    version: integer("version").notNull(),
    status: text("status", { enum: VERSION_STATUS }).notNull(),
    /** JSON: PlaybookContent. */
    content: text("content").notNull(),
    /** JSON: the PlaybookDifference list the reviewer resolved. */
    resolvedDifferences: text("resolved_differences").notNull().default("[]"),
    submittedBy: text("submitted_by").notNull(),
    submittedAt: text("submitted_at").notNull(),
    assignedReviewer: text("assigned_reviewer").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
    decisionNote: text("decision_note"),
  },
  (t) => [uniqueIndex("playbook_versions_unique").on(t.playbookId, t.version)],
);

// ---------- WhatsApp reply consolidation (docs/reply-consolidation.md section 6). Append-only: triggers in ./ddl.ts. ----------

/** One row per outbound service message (agent, Airis or bot). avoidableRule is the locked rule that classes it avoidable, else null. */
export const waServiceMessages = sqliteTable("wa_service_messages", {
  id: text("id").primaryKey(),
  at: text("at").notNull(),
  /** "2026-10" */
  month: text("month").notNull(),
  numberId: text("number_id").notNull(),
  queue: text("queue").notNull(),
  conversationId: text("conversation_id").notNull(),
  sender: text("sender", { enum: ["agent", "airis", "bot"] }).notNull(),
  text: text("text").notNull(),
  avoidableRule: text("avoidable_rule"),
  /** Decided in time order: the first 1,000 per number per month are free; before the charging date nothing is charged. */
  charged: integer("charged", { mode: "boolean" }).notNull(),
});

/** The intervention log (AU1). originals is a JSON array of strings. */
export const replyInterventions = sqliteTable("reply_interventions", {
  id: text("id").primaryKey(),
  at: text("at").notNull(),
  chatId: text("chat_id").notNull(),
  queue: text("queue").notNull(),
  numberId: text("number_id").notNull(),
  actorType: text("actor_type", { enum: ["agent", "airis", "bot"] }).notNull(),
  actorId: text("actor_id").notNull(),
  kind: text("kind").notNull(),
  rule: text("rule"),
  originals: text("originals").notNull().default("[]"),
  finalText: text("final_text"),
  messagesAvoided: integer("messages_avoided").notNull().default(0),
  /** Message optimization (docs/behavioral-intelligence.md 5.7). The table is append-only, so the agent's decision is a second row with the same advice_id. */
  adviceId: text("advice_id"),
  recommendation: text("recommendation"),
  /** Who approved sending a substantive recommendation, and when. */
  approvedBy: text("approved_by"),
  approvedAt: text("approved_at"),
  /** confirmed: a message avoided because the agent took the advice. estimated: an avoidable message that went out. */
  outcome: text("outcome", { enum: ["confirmed", "estimated"] }),
});
