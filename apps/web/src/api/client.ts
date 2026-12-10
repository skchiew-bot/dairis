import type { z } from "zod";
import {
  SessionStatus,
  SignOutResponse,
  GoldCaseRevision, Withdraw, ConfirmPlaybookResponse, PlaybookRun, AssistGoldCase, KnowledgeArticle, PlaybookSubmission, StpFlag, ConfirmPlaybookItem, PlaybookDraftRequest,
  AgentStatusResponse, AgentView, AirisPanel, ChatActionResponse, ChatDetail, ChatList, CloseChatResponse, DisplaySettings, CheckDraftResponse, OpenCaseResponse, DisplaySettingsUpdate, CaseAction, Health, Journey, Meta,
  ChatTimingSettings, SimulatorQuietResponse, AccountSearchResponse, SimulatorAnotherAccountResponse, SimulatorEmailResponse,
  DemoScenarioSets, DemoRunState, DemoCustomerMessageResponse, DemoEvents, DemoChatView, ApiHealthReport, Trace, type DemoSetId, RevealResponse, SendMessageResponse, Session, WebhookResponse,
  ApproveRecommendationResponse, CoverageMetrics, EvaluationDetail, EvaluationList, ImprovementsMetrics, MailboxReadResponse, ReviewQueue, ReviewResponse,
  ActivitySettings, MonitoringOverview, InteractionEffortDetail, PostActivitySignalsResponse, type PostActivitySignals,
  ArticulateResponse, ArticulatorKeepResponse, ArticulatorQuality, SetWaitingResponse, ChatAuditTrail, NextStepDetails,
  DemoUsers, GoldTaxonomy, GoldSourceList, GoldPrefill, GoldCaseList, GoldCaseDetail, GoldWriteResponse, GoldQueue, PlaybookList, PlaybookDetail, PlaybookDraftResponse,
  type GoldCaseSubmission, type ReviewDecision, type PlaybookContent, 
  RoutingMetrics, SendSurveyResponse, SpendMetrics, StartEvaluationResponse, SurveyDetailResponse, SurveyInsightsView,
  HoldSendResponse, HoldCancelResponse, AdviseDraftResponse, ReplyConsolidationSettings, WaOverview, WaRoi, WaBaseline, WaReconciliation, WaInterventionList, WaLlmCallList, WaServiceMessageList,
  type EvaluationListQuery, type ReviewSubmission, type SendSurvey, type StartEvaluation,
  type ArticulateRequest, type AccountSearch, type AddInquiry, type ChatAction, type CloseChat,  type RevealField, type SendMessage, type SetAgentStatus, type DemoSignIn, type LiveSignIn, type Intervention, type WhatsAppWebhook,
} from "@dairis/contracts";
import { getSession } from "./session";
import { recordCall, redact, shortBody } from "./lastCall";

/** Every call returns a result; nothing throws. 404, 501 and 503 read as "not available yet" for routes still being built. */
export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; unavailable: boolean; body?: unknown };

/** keepalive: the request may outlive the page (page hide). quiet: kept off the API bar (background calls every few seconds). */
type Opts<S extends z.ZodTypeAny> = { method?: string; body?: unknown; schema: S; keepalive?: boolean; quiet?: boolean };

async function call<S extends z.ZodTypeAny>(path: string, { method = "GET", body, schema, keepalive, quiet = false }: Opts<S>): Promise<ApiResult<z.infer<S>>> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = getSession()?.token;
  if (token) headers.authorization = `Bearer ${token}`;
  const shown = body === undefined ? path : `${path} ${shortBody(redact(body), 80)}`;
  let status = 0;
  let json: unknown;
  try {
    const res = await fetch(path, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body), ...(keepalive ? { keepalive: true } : {}) });
    status = res.status;
    json = await res.json().catch(() => undefined);
  } catch {
    if (!quiet) recordCall({ method, path: shown, body: "Airis API is not reachable" });
    return { ok: false, status: 0, error: "The Airis API is not reachable.", unavailable: false };
  }
  if (!quiet) recordCall({ method, path: shown, status, body: shortBody(redact(json)) });
  if (status >= 200 && status < 300) {
    const parsed = schema.safeParse(json);
    if (parsed.success) return { ok: true, status, data: parsed.data };
    return { ok: false, status, error: "The API answered in an unexpected shape.", unavailable: false };
  }
  // Most errors are { error }; the send pause's 409 is { code, message, pausedUntil }.
  const text = (k: string) => (json && typeof json === "object" && typeof (json as Record<string, unknown>)[k] === "string" ? ((json as Record<string, string>)[k]) : null);
  const error = text("error") ?? text("message") ?? `Request failed (${status}).`;
  return { ok: false, status, error, unavailable: status === 404 || status === 501 || status === 503, body: json };
}

const enc = encodeURIComponent;
const post = <S extends z.ZodTypeAny>(path: string, body: unknown, schema: S) => call(path, { method: "POST", body, schema });

// ---------- Phase 2 routes ----------
export const getHealth = () => call("/health", { schema: Health });
export const getMeta = () => call("/v1/meta", { schema: Meta });
export const signInDemo = (body: z.infer<typeof DemoSignIn>) => post("/v1/auth/demo", body, Session);
/** Live sign-in (username and password). The API checks them; the password is never stored or shown here. */
export const signInLive = (body: z.infer<typeof LiveSignIn>) => post("/v1/auth/live", body, Session);
/** Whether the stored session is still known to the API (a restart ends every session). */
export const getSessionStatus = () => call("/v1/auth/session", { schema: SessionStatus });
export const signOutApi = () => call("/v1/auth/sign-out", { method: "POST", schema: SignOutResponse });
export const getAgent = (agentId: string) => call(`/v1/agents/${enc(agentId)}`, { schema: AgentView });
export const setAgentStatus = (agentId: string, status: z.infer<typeof SetAgentStatus>["status"]) => post(`/v1/agents/${enc(agentId)}/status`, { status }, AgentStatusResponse);
export const postWhatsAppWebhook = (body: z.infer<typeof WhatsAppWebhook>) => post("/v1/channels/whatsapp/webhook", body, WebhookResponse);
export const listChats = (agent?: string) => call(`/v1/chats${agent ? `?agent=${enc(agent)}` : ""}`, { schema: ChatList });
export const getChat = (id: string) => call(`/v1/chats/${enc(id)}`, { schema: ChatDetail });
export const sendMessage = (id: string, body: z.infer<typeof SendMessage>) => post(`/v1/chats/${enc(id)}/messages`, body, SendMessageResponse);
export const getJourney = (customerId: string) => call(`/v1/customers/${enc(customerId)}/journey`, { schema: Journey });

// ---------- Phase 4 routes (may answer 404 or 501 until built) ----------
export const getAirisPanel = (id: string) => call(`/v1/chats/${enc(id)}/airis`, { schema: AirisPanel });
export const chatAction = (id: string, type: z.infer<typeof ChatAction>["type"], inquiry?: number) => post(`/v1/chats/${enc(id)}/actions`, { type, ...(inquiry && inquiry > 1 ? { inquiry } : {}) }, ChatActionResponse);
export const revealField = (id: string, field: z.infer<typeof RevealField>["field"], inquiry = 1) => post(`/v1/chats/${enc(id)}/reveal`, { field, ...(inquiry > 1 ? { inquiry } : {}) }, RevealResponse);
export const searchAccounts = (id: string, body: z.infer<typeof AccountSearch>) => post(`/v1/chats/${enc(id)}/accounts/search`, body, AccountSearchResponse);
export const addInquiry = (id: string, body: z.infer<typeof AddInquiry>) => post(`/v1/chats/${enc(id)}/inquiries`, body, ChatDetail);
export const selectInquiry = (id: string, number: number) => post(`/v1/chats/${enc(id)}/inquiries/active`, { number }, AirisPanel);
export const askAboutAnotherAccount = (id: string) => post(`/v1/simulator/chats/${enc(id)}/another-account`, {}, SimulatorAnotherAccountResponse);
/** Customer Sends an Email (Demo): the simulator sends the demo email customer's first email to the Email route. 409 once it has arrived. */
export const requestDemoEmail = () => post("/v1/simulator/email", {}, SimulatorEmailResponse);
export const postIntervention = (id: string, body: z.infer<typeof Intervention>) => post(`/v1/chats/${enc(id)}/interventions`, body, ChatActionResponse);
export const closeChat = (id: string, reason: z.infer<typeof CloseChat>["reason"]) => post(`/v1/chats/${enc(id)}/close`, { reason }, CloseChatResponse);
export const getSettings = () => call("/v1/settings", { schema: DisplaySettings });
export const getChatTiming = () => call("/v1/settings/chat-timing", { schema: ChatTimingSettings });
export const putChatTiming = (s: Partial<z.infer<typeof ChatTimingSettings>>) => call("/v1/settings/chat-timing", { method: "PUT", body: s, schema: ChatTimingSettings });
/** Demo control, Simulator mode only: while quiet the simulator sends no customer replies for this chat. */
export const setCustomerQuiet = (id: string, quiet: boolean) => post(`/v1/simulator/chats/${enc(id)}/quiet`, { quiet }, SimulatorQuietResponse);
export const putSettings = (s: z.infer<typeof DisplaySettingsUpdate>) => call("/v1/settings", { method: "PUT", body: s, schema: DisplaySettings });

// ---------- Workbench Option 1 routes ----------
export const checkDraft = (id: string, text: string) => post(`/v1/chats/${enc(id)}/messages/check`, { text }, CheckDraftResponse);
export const keepArticulator = (id: string, draftHash: string) => post(`/v1/chats/${enc(id)}/articulator/keep`, { draftHash }, ArticulatorKeepResponse);
/** Articulate (docs/articulate-button.md): the draft rewritten in the chosen language, tone and level. */
export const articulateDraft = (id: string, body: ArticulateRequest) => post(`/v1/chats/${enc(id)}/articulator/articulate`, body, ArticulateResponse);
/** Waiting for Agent / Waiting for Customer switch: the API stores it and returns whose turn it is now. */
export const setWaiting = (id: string, waitingOn: "agent" | "customer" | "internal" | "external", note?: string) => post(`/v1/chats/${enc(id)}/waiting`, note ? { waitingOn, note } : { waitingOn }, SetWaitingResponse);
export const getArticulatorQuality = () => call("/v1/quality/articulator", { schema: ArticulatorQuality });
export const openCase = (id: string, action: z.infer<typeof CaseAction>) => post(`/v1/chats/${enc(id)}/case`, { action }, OpenCaseResponse);

// ---------- Phase 5 routes: Caira surveys, evaluations ----------
const query = (q: Record<string, string | number | undefined>) => {
  const p = Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${enc(String(v))}`);
  return p.length ? `?${p.join("&")}` : "";
};
export const sendSurvey = (body: SendSurvey) => post("/v1/surveys", body, SendSurveyResponse);
export const listSurveys = (status?: "held" | "sent" | "replied") => call(`/v1/surveys${query({ status })}`, { schema: SurveyInsightsView });
export const getSurvey = (id: string) => call(`/v1/surveys/${enc(id)}`, { schema: SurveyDetailResponse });
export const readMailbox = (unreadOnly = true) => post("/v1/surveys/mailbox/read", { unreadOnly }, MailboxReadResponse);
export const startEvaluation = (body: StartEvaluation) => post("/v1/evaluations", body, StartEvaluationResponse);
export const listEvaluations = (q: EvaluationListQuery = {}) => call(`/v1/evaluations${query(q)}`, { schema: EvaluationList });
export const getEvaluation = (id: string) => call(`/v1/evaluations/${enc(id)}`, { schema: EvaluationDetail });
export const approveRecommendation = (id: string, note?: string) => post(`/v1/evaluations/${enc(id)}/recommendation/approve`, note ? { note } : {}, ApproveRecommendationResponse);

// ---------- Phase 6 routes: reviews and metrics ----------
export const listReviews = (status: "pending" | "completed" | "all" = "pending") => call(`/v1/reviews${query({ status })}`, { schema: ReviewQueue });
export const submitReview = (evaluationId: string, body: ReviewSubmission) => post(`/v1/reviews/${enc(evaluationId)}`, body, ReviewResponse);
export const getCoverage = () => call("/v1/metrics/coverage", { schema: CoverageMetrics });
/** The API recalculates every figure for the given QA cost per person. React never computes them. */
export const getSpend = (qaCostPerPersonRm?: number) => call(`/v1/metrics/spend${query({ qaCostPerPersonRm })}`, { schema: SpendMetrics });
export const getRouting = () => call("/v1/metrics/routing", { schema: RoutingMetrics });
export const getImprovements = () => call("/v1/metrics/improvements", { schema: ImprovementsMetrics });

// ---------- Gold Case Management and Playbooks ----------
export const getDemoUsers = () => call("/v1/auth/demo-users", { schema: DemoUsers });
export const getGoldTaxonomy = () => call("/v1/gold-cases/taxonomy", { schema: GoldTaxonomy });
export const getGoldSources = (sourceType: "qa_interaction" | "resolved_case") => call(`/v1/gold-cases/sources${query({ sourceType })}`, { schema: GoldSourceList });
export const getGoldPrefill = (sourceType: "qa_interaction" | "resolved_case", sourceRef: string) => call(`/v1/gold-cases/prefill${query({ sourceType, sourceRef })}`, { schema: GoldPrefill });
export const listGoldCases = (q: { q?: string; categoryId?: string; sourceType?: string; status?: string } = {}) => call(`/v1/gold-cases${query(q)}`, { schema: GoldCaseList });
export const getGoldCase = (id: string) => call(`/v1/gold-cases/${enc(id)}`, { schema: GoldCaseDetail });
export const submitGoldCase = (body: GoldCaseSubmission) => post("/v1/gold-cases", body, GoldWriteResponse);
export const reviseGoldCase = (id: string, body: z.infer<typeof GoldCaseRevision>) => post(`/v1/gold-cases/${enc(id)}/revisions`, body, GoldWriteResponse);
export const decideGoldCase = (id: string, body: ReviewDecision) => post(`/v1/gold-cases/${enc(id)}/decision`, body, GoldWriteResponse);
export const withdrawGoldCase = (id: string, body: z.infer<typeof Withdraw>) => post(`/v1/gold-cases/${enc(id)}/withdraw`, body, GoldWriteResponse);
export const getGoldQueue = () => call("/v1/gold-cases/queue", { schema: GoldQueue });
export const listPlaybooks = (q: { q?: string; categoryId?: string; status?: string } = {}) => call(`/v1/playbooks${query(q)}`, { schema: PlaybookList });
export const getPlaybook = (id: string) => call(`/v1/playbooks/${enc(id)}`, { schema: PlaybookDetail });
export const submitPlaybook = (body: z.input<typeof PlaybookSubmission>) => post("/v1/playbooks", body, GoldWriteResponse);
export const revisePlaybook = (id: string, body: z.input<typeof PlaybookSubmission>) => post(`/v1/playbooks/${enc(id)}/revisions`, body, GoldWriteResponse);
export const decidePlaybook = (id: string, body: ReviewDecision) => post(`/v1/playbooks/${enc(id)}/decision`, body, GoldWriteResponse);
export const withdrawPlaybook = (id: string, body: z.infer<typeof Withdraw>) => post(`/v1/playbooks/${enc(id)}/withdraw`, body, GoldWriteResponse);
export const flagPlaybookStp = (id: string, body: z.infer<typeof StpFlag>) => post(`/v1/playbooks/${enc(id)}/stp`, body, GoldWriteResponse);
export const draftPlaybook = (body: z.infer<typeof PlaybookDraftRequest>) => post("/v1/playbooks/draft", body, PlaybookDraftResponse);
export const confirmPlaybookItem = (chatId: string, body: z.infer<typeof ConfirmPlaybookItem>) => post(`/v1/chats/${enc(chatId)}/playbook/confirm`, body, ConfirmPlaybookResponse);
export const getPlaybookRun = (chatId: string, playbookId: string) => call(`/v1/chats/${enc(chatId)}/playbooks/${enc(playbookId)}`, { schema: PlaybookRun });
export const getAssistGoldCase = (chatId: string, goldCaseId: string) => call(`/v1/chats/${enc(chatId)}/gold-cases/${enc(goldCaseId)}`, { schema: AssistGoldCase });
export const getKnowledgeArticle = (id: string) => call(`/v1/knowledge/${enc(id)}`, { schema: KnowledgeArticle });

// ---------- Reply consolidation (docs/reply-consolidation.md) ----------
/** Rule-based advice while the agent types. Never calls a model (LM4). The full check stays on Send. */
export const adviseDraft = (id: string, text: string) => post(`/v1/chats/${enc(id)}/messages/advise`, { text }, AdviseDraftResponse);
/** No Next Step: the verified details of the current step (simulated case data). Audited by the API. */
export const getNextStepDetails = (id: string) => post(`/v1/chats/${enc(id)}/next-step/details`, {}, NextStepDetails);
/** The chat's Audit Trail: Airis decisions read from audit_events, newest first. */
export const getChatAudit = (id: string) => call(`/v1/chats/${enc(id)}/audit`, { schema: ChatAuditTrail });
export const holdSend = (id: string) => post(`/v1/chats/${enc(id)}/hold/send`, {}, HoldSendResponse);
export const holdCancel = (id: string) => post(`/v1/chats/${enc(id)}/hold/cancel`, {}, HoldCancelResponse);
export const getReplyConsolidation = () => call("/v1/settings/reply-consolidation", { schema: ReplyConsolidationSettings });
export const putReplyConsolidation = (s: Partial<z.infer<typeof ReplyConsolidationSettings>>) => call("/v1/settings/reply-consolidation", { method: "PUT", body: s, schema: ReplyConsolidationSettings });
export const getWaOverview = (queue?: string) => call(`/v1/whatsapp-cost/overview${query({ queue })}`, { schema: WaOverview });
export const getWaRoi = () => call("/v1/whatsapp-cost/roi", { schema: WaRoi });
export const getWaBaseline = () => call("/v1/whatsapp-cost/baseline", { schema: WaBaseline });
export const getWaReconciliation = () => call("/v1/whatsapp-cost/reconciliation", { schema: WaReconciliation });
export const listWaInterventions = (q: Record<string, string | number | undefined>) => call(`/v1/whatsapp-cost/interventions${query(q)}`, { schema: WaInterventionList });
export const listWaLlmCalls = (q: Record<string, string | number | undefined>) => call(`/v1/whatsapp-cost/llm-calls${query(q)}`, { schema: WaLlmCallList });
export const listWaServiceMessages = (q: Record<string, string | number | undefined>) => call(`/v1/whatsapp-cost/service-messages${query(q)}`, { schema: WaServiceMessageList });

/** Downloads an export CSV with the session token. The file is whatever the API sends; nothing is built here. */
export async function downloadWaCsv(kind: "interventions" | "llm-calls" | "service-messages" | "roi", q: Record<string, string | number | undefined> = {}): Promise<{ ok: boolean; error?: string }> {
  const token = getSession()?.token;
  const path = `/v1/whatsapp-cost/export/${kind}.csv${query(q)}`;
  try {
    const res = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    recordCall({ method: "GET", path, status: res.status, body: "CSV" });
    if (!res.ok) return { ok: false, error: `Export failed (${res.status}).` };
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; a.download = `whatsapp-cost-${kind}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  } catch { return { ok: false, error: "The Airis API is not reachable." }; }
}

// ---------- Agent Activity and Agent Monitoring (docs/agent-activity.md) ----------
/** Focus signals: facts only (which chat, visible, focused, input happened), never text, keys or positions. keepalive lets the last batch leave as the page hides. */
export const postActivitySignals = (body: PostActivitySignals, keepalive = false) => call("/v1/activity/signals", { method: "POST", body, schema: PostActivitySignalsResponse, keepalive, quiet: true });
export const getActivitySettings = () => call("/v1/settings/activity", { schema: ActivitySettings, quiet: true });
export const putActivitySettings = (s: Partial<z.infer<typeof ActivitySettings>>) => call("/v1/settings/activity", { method: "PUT", body: s, schema: ActivitySettings });
export const getMonitoringOverview = () => call("/v1/monitoring/overview", { schema: MonitoringOverview });
export const getMonitoringChat = (id: string) => call(`/v1/monitoring/chats/${enc(id)}`, { schema: InteractionEffortDetail });
/** Background refresh (every few seconds on the Demo Control Center): kept off the API bar. */
export const getMonitoringChatQuiet = (id: string) => call(`/v1/monitoring/chats/${enc(id)}`, { schema: InteractionEffortDetail, quiet: true });

// ---------- Demo Control Center (docs/behavioral-intelligence.md section 8). Simulator only, needs demo.control. ----------
export const getDemoScenarioSets = () => call("/v1/demo/scenario-sets", { schema: DemoScenarioSets });
export const getDemoRun = () => call("/v1/demo/run", { schema: DemoRunState, quiet: true });
/** Start Set and Reset: the API resets the Simulator world and the simulator plays the set. */
export const startDemoRun = (setId: DemoSetId) => post("/v1/demo/run", { setId }, DemoRunState);
export const sendDemoCustomerMessage = (chatId: string, text: string) => post("/v1/demo/customer-message", { chatId, text }, DemoCustomerMessageResponse);
export const getDemoEvents = (after?: string, limit = 150) => call(`/v1/demo/events?limit=${limit}${after ? `&after=${enc(after)}` : ""}`, { schema: DemoEvents, quiet: true });
export const getDemoChat = (id: string) => call(`/v1/demo/chats/${enc(id)}`, { schema: DemoChatView, quiet: true });
export const listChatsQuiet = () => call("/v1/chats", { schema: ChatList, quiet: true });
export const getAirisPanelQuiet = (id: string) => call(`/v1/chats/${enc(id)}/airis`, { schema: AirisPanel, quiet: true });
/** GET /v1/observability/api: per-route counts, errors and latency. Answers 404 until the governance routes are in. */
export const getApiHealth = () => call("/v1/observability/api", { schema: ApiHealthReport, quiet: true });
/** GET /v1/observability/trace/{id}: everything one request caused. Answers 404 until the governance routes are in. */
export const getTrace = (correlationId: string) => call(`/v1/observability/trace/${enc(correlationId)}`, { schema: Trace });

/** Download Report (CSV): GET /v1/monitoring/report.csv with the session token. The API builds and audits the file; nothing is built here. */
export async function downloadMonitoringReport(): Promise<{ ok: boolean; error?: string }> {
  const token = getSession()?.token;
  const path = "/v1/monitoring/report.csv";
  try {
    const res = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {}, credentials: "same-origin" });
    recordCall({ method: "GET", path, status: res.status, body: "CSV" });
    if (!res.ok) return { ok: false, error: res.status === 404 || res.status === 501 || res.status === 503 ? "The report is not available yet." : `The report did not download (${res.status}).` };
    const named = /filename="?([^";]+)"?/i.exec(res.headers.get("content-disposition") ?? "")?.[1];
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; a.download = named ?? "agent-monitoring-report.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  } catch { return { ok: false, error: "The Airis API is not reachable." }; }
}
