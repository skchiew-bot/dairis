import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { DEMO_TODAY, schema } from "@dairis/db";
import { AccountSearch, AccountSearchResponse, AddInquiry, SelectInquiry, AdviseDraftResponse, AirisPanel, ChatAuditTrail, NextStepDetails, ArticulateRequest, ArticulateResponse, ArticulatorKeep, ArticulatorKeepResponse, HoldCancelResponse, HoldSendResponse, CheckDraft, CheckDraftResponse, ChatAction, ChatActionResponse, ChatDetail, AssistGoldCase, ConfirmPlaybookItem, ConfirmPlaybookResponse, ChatList, KnowledgeArticle, PlaybookRun, CloseChat, CloseChatResponse, Intervention, Journey, OpenCase, OpenCaseResponse, RevealField as RevealFieldBody, RevealResponse, SendMessage, SendMessageResponse, SetWaiting, SetWaitingResponse } from "@dairis/contracts";
import { ticketStatusOf } from "../airis/cases.js";
import { caseCheckFromScenario } from "../airis/caseCheck.js";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { assistGoldCase, playbookRun } from "../gold/brief.js";
import { signedIn } from "../gold/people.js";
import { scenarioOf } from "../airis/panel.js";
import { chatAuditTrail } from "../audit/trail.js";
import { getChatDetail, listChats, scenarioForCustomer } from "../chats/views.js";
import { findScenario, sessionWorld, worldOfCustomerId } from "../live/world.js";
import { AssistFeedback, AssistFeedbackResponse } from "@dairis/contracts";
import { recordAssistFeedback } from "../activity/assist.js";

/** Channel family for counting, by keyword: "WhatsApp self-service" → whatsapp, "Survey reply by email" → email, "Facebook comment" → facebook. */
const CHANNEL_KEYWORDS: [RegExp, string][] = [[/whatsapp/i, "whatsapp"], [/e-?mail/i, "email"], [/live ?chat/i, "live_chat"], [/facebook/i, "facebook"], [/voice|call/i, "voice"], [/self.?service/i, "self_service"]];
const channelFamily = (channel: string) => CHANNEL_KEYWORDS.find(([re]) => re.test(channel))?.[1] ?? channel.trim().toLowerCase();

export async function chatRoutes(app: FastifyInstance, ctx: AppContext) {
  const mustChat = (id: string) => {
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get();
    if (!chat) throw new HttpError(404, `Chat ${id} not found`);
    return chat;
  };

  /**
   * Live mode: a session serves one world, and a chat or customer of the other world is 404 on every route. A request with no session
   * (the simulator, tests) is served the Simulator (telco) world, as sessionWorld says, so only a Live sign-in ever reaches a Live chat.
   */
  app.addHook("preHandler", async (req) => {
    const params = (req.params ?? {}) as { id?: string };
    if (!params.id) return;
    const world = sessionWorld(ctx, req);
    if (req.url.startsWith("/v1/chats/")) {
      const chat = ctx.db.select({ w: schema.chats.world }).from(schema.chats).where(eq(schema.chats.id, params.id)).get();
      if (chat && chat.w !== world) throw new HttpError(404, `Chat ${params.id} not found`);
    } else if (req.url.startsWith("/v1/customers/")) {
      if (worldOfCustomerId(params.id) !== world) throw new HttpError(404, `Customer ${params.id} not found`);
    }
  });

  app.get("/v1/chats", async (req) => {
    const { agent } = parseInput(z.object({ agent: z.string().min(1).optional() }), req.query, "query");
    const world = sessionWorld(ctx, req);
    return ChatList.parse({ chats: listChats(ctx, agent, new Date(), world), notice: world === "ewallet" ? ctx.live.notice() : null });
  });

  app.get<{ Params: { id: string } }>("/v1/chats/:id", async (req) => {
    const chat = getChatDetail(ctx, req.params.id);
    if (!chat) throw new HttpError(404, `Chat ${req.params.id} not found`);
    return ChatDetail.parse(chat);
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/messages", async (req) => {
    const body = parseInput(SendMessage, req.body);
    const chat = mustChat(req.params.id);
    if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    return SendMessageResponse.parse(await ctx.engine.send(chat.id, body, chat.agentId));
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/messages/check", async (req) => {
    const body = parseInput(CheckDraft, req.body);
    const chat = mustChat(req.params.id);
    if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    return CheckDraftResponse.parse(await ctx.engine.checkDraft(chat.id, body.text, chat.agentId));
  });

  /** Verified details for the current step's next step (simulated case data). Audited chat.next_step_details_retrieved; 404 when the step has none. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/next-step/details", async (req) => {
    const chat = mustChat(req.params.id);
    return NextStepDetails.parse(await ctx.engine.nextStepDetails(chat.id, chat.agentId ?? "unassigned"));
  });

  /** The chat's Audit Trail: Airis decisions read from audit_events, newest first. Read-only; writes no audit row. */
  app.get<{ Params: { id: string } }>("/v1/chats/:id/audit", async (req) => ChatAuditTrail.parse(chatAuditTrail(ctx, mustChat(req.params.id).id)));

  /**
   * Articulate (docs/articulate-button.md section 4): the draft rewritten in the chosen language, tone and level, by the chat's own
   * provider, or by the offline rules with the Mock provider. Audited articulator.articulated. 409 for a chat with no agent or one that has ended.
   */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/articulator/articulate", async (req) => {
    const body = parseInput(ArticulateRequest, req.body);
    const chat = mustChat(req.params.id);
    return ArticulateResponse.parse(await ctx.engine.articulate(chat.id, body, chat.agentId ?? "unassigned"));
  });

  /** Keep Mine: the agent kept the draft as written. Audited articulator.version_kept. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/articulator/keep", async (req) => {
    const { draftHash } = parseInput(ArticulatorKeep, req.body);
    const chat = mustChat(req.params.id);
    return ArticulatorKeepResponse.parse(await ctx.engine.articulatorKeep(chat.id, draftHash, chat.agentId ?? "unassigned"));
  });

  /** Waiting switch (docs/waiting-switch.md) with the four pending parties (docs/behavioral-intelligence.md 5.4). Audited chat.waiting_set. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/waiting", async (req) => {
    const body = parseInput(SetWaiting, req.body);
    // A note names who an internal or external wait is on; the agent and the customer need none.
    if (body.note && body.waitingOn !== "internal" && body.waitingOn !== "external") throw new HttpError(400, "A note is only for a wait on an internal team or an external party");
    const chat = mustChat(req.params.id);
    return SetWaitingResponse.parse(await ctx.engine.setWaiting(chat.id, body.waitingOn, chat.agentId ?? "unassigned", body.note));
  });

  /** Proactive assistance (docs/behavioral-intelligence.md 5.8): the agent opened, used or dismissed Airis's offer. Audited airis.assist_feedback. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/assist/feedback", async (req) => {
    const body = parseInput(AssistFeedback, req.body);
    const chat = mustChat(req.params.id);
    return AssistFeedbackResponse.parse(await ctx.engine.exclusive(chat.id, () => recordAssistFeedback(ctx, chat.id, body, chat.agentId ?? "unassigned")));
  });

  /**
   * Rule-based advice only, while the agent types: reply consolidation (greeting-only, waiting note, bundled questions, exception) and
   * the Articulator AI strip. Never calls a model (LM4). Changes no message; the first flag of a draft audits articulator.draft_flagged.
   */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/messages/advise", async (req) => {
    const body = parseInput(CheckDraft, req.body);
    const chat = mustChat(req.params.id);
    if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    return AdviseDraftResponse.parse(await ctx.engine.advise(chat.id, body.text, chat.agentId ?? "unassigned"));
  });

  /** Send Now: delivers the held reply at once. Audited chat.hold_sent. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/hold/send", async (req) => {
    const chat = mustChat(req.params.id);
    return HoldSendResponse.parse(await ctx.engine.holdSend(chat.id, chat.agentId ?? "unassigned"));
  });

  /** Edit: the held parts go back to the composer. Audited chat.hold_cancelled. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/hold/cancel", async (req) => {
    const chat = mustChat(req.params.id);
    return HoldCancelResponse.parse(await ctx.engine.holdCancel(chat.id, chat.agentId ?? "unassigned"));
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/actions", async (req) => {
    const body = parseInput(ChatAction, req.body);
    const chat = mustChat(req.params.id);
    const panel = await ctx.engine.action(chat.id, body.type, chat.agentId ?? "unassigned", body.auto ?? false, body.inquiry);
    return ChatActionResponse.parse({ chatId: chat.id, panel });
  });

  /** A full value leaves the API only here: 401 without a signed-in person, and the audit row names the person who saw it. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/reveal", async (req) => {
    const person = signedIn(ctx, req);
    const { field, inquiry } = parseInput(RevealFieldBody, req.body);
    const chat = mustChat(req.params.id);
    return RevealResponse.parse(await ctx.engine.reveal(chat.id, field, person.id, inquiry));
  });

  /** Find an Account: exact matches only, masked values only. Audited chat.account_search without the query. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/accounts/search", async (req) => {
    const body = parseInput(AccountSearch, req.body);
    const chat = mustChat(req.params.id);
    return AccountSearchResponse.parse(await ctx.engine.searchAccounts(chat.id, body, chat.agentId ?? "unassigned"));
  });

  /** Adds the searched account as the next inquiry, makes it active and returns the chat. Audited chat.inquiry_added. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/inquiries", async (req) => {
    const body = parseInput(AddInquiry, req.body);
    const chat = mustChat(req.params.id);
    await ctx.engine.addInquiry(chat.id, body, chat.agentId ?? "unassigned");
    return ChatDetail.parse(getChatDetail(ctx, chat.id));
  });

  /** Selects an inquiry and returns the Airis panel. Audited chat.inquiry_selected. */
  app.post<{ Params: { id: string } }>("/v1/chats/:id/inquiries/active", async (req) => {
    const { number } = parseInput(SelectInquiry, req.body);
    const chat = mustChat(req.params.id);
    return AirisPanel.parse(await ctx.engine.selectInquiry(chat.id, number, chat.agentId ?? "unassigned"));
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/interventions", async (req) => {
    const body = parseInput(Intervention, req.body);
    const chat = mustChat(req.params.id);
    const panel = await ctx.engine.intervene(chat.id, body.number, chat.agentId ?? "unassigned");
    return ChatActionResponse.parse({ chatId: chat.id, panel });
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/case", async (req) => {
    const body = parseInput(OpenCase, req.body);
    const chat = mustChat(req.params.id);
    if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    return OpenCaseResponse.parse(await ctx.engine.openCase(chat.id, body.action, chat.agentId));
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/playbook/confirm", async (req) => {
    const body = parseInput(ConfirmPlaybookItem, req.body);
    const chat = mustChat(req.params.id);
    const out = await ctx.engine.confirmPlaybookItem(chat.id, body, chat.agentId ?? "unassigned");
    return ConfirmPlaybookResponse.parse({ chatId: chat.id, ...out });
  });

  const handoverOf = (chat: { scenarioId: string }) => scenarioOf(ctx, chat)?.handoverSummary ?? "";

  app.get<{ Params: { id: string; playbookId: string } }>("/v1/chats/:id/playbooks/:playbookId", async (req) => {
    const chat = mustChat(req.params.id);
    return PlaybookRun.parse(playbookRun(ctx, chat, req.params.playbookId, handoverOf(chat)));
  });

  app.get<{ Params: { id: string; goldCaseId: string } }>("/v1/chats/:id/gold-cases/:goldCaseId", async (req) => {
    const chat = mustChat(req.params.id);
    return AssistGoldCase.parse(assistGoldCase(ctx, chat, req.params.goldCaseId, handoverOf(chat)));
  });

  app.get<{ Params: { id: string } }>("/v1/knowledge/:id", async (req) => {
    signedIn(ctx, req);
    if (sessionWorld(ctx, req) === "ewallet") {
      const kb = ctx.scenarios.kb;
      const k = kb.articles.find((x) => x.id === req.params.id);
      if (!k) throw new HttpError(404, `Knowledge article ${req.params.id} not found`);
      return KnowledgeArticle.parse({ id: k.id, title: k.title, version: 1, approvedAt: kb.approvedAt, owner: kb.owner, summary: k.summary, points: k.body, scenarioIds: [], caption: kb.caption });
    }
    const a = ctx.scenarios.gold.knowledgeArticles.find((k) => k.id === req.params.id);
    if (!a) throw new HttpError(404, `Knowledge article ${req.params.id} not found`);
    return KnowledgeArticle.parse(a);
  });

  app.post<{ Params: { id: string } }>("/v1/chats/:id/close", async (req) => {
    const body = parseInput(CloseChat, req.body);
    const chat = mustChat(req.params.id);
    return CloseChatResponse.parse(await ctx.engine.close(chat.id, body.reason, chat.agentId ?? "unassigned"));
  });

  app.get<{ Params: { id: string } }>("/v1/chats/:id/airis", async (req) => AirisPanel.parse(ctx.engine.panel(mustChat(req.params.id).id)));

  app.get<{ Params: { id: string } }>("/v1/customers/:id/journey", async (req) => {
    const customer = ctx.db.select().from(schema.customers).where(eq(schema.customers.id, req.params.id)).get();
    if (!customer) throw new HttpError(404, `Customer ${req.params.id} not found`);
    const contacts = ctx.db.select().from(schema.contacts).where(eq(schema.contacts.customerId, customer.id)).all().sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
    const chats = ctx.db.select().from(schema.chats).where(eq(schema.chats.customerId, customer.id)).all().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const chat = chats.find((c) => c.section !== "ended") ?? chats[0];
    // A Simulator customer's scenario is found by id; a Live customer's is the persona scenario of their chat (the same on every step).
    const sc = worldOfCustomerId(customer.id) === "ewallet" ? (chat ? findScenario(ctx, chat) : undefined) : scenarioForCustomer(ctx, customer.id);
    const cc = sc ? caseCheckFromScenario(sc) : null;
    const todaySummary = sc?.journey.contacts.find((c) => c.date === "Today")?.summary ?? null;
    return Journey.parse({
      customerId: customer.id,
      headline: sc?.journey.headline ?? null,
      contacts: contacts.map((c) => ({ id: c.id, date: c.startedAt, channel: c.channel, summary: c.summary, ticketId: c.ticketId ?? null, ticketStatus: ticketStatusOf(ctx, c.ticketId) })),
      today: chat ? { chatId: chat.id, channel: chat.channel, startedAt: chat.createdAt, summary: todaySummary } : null,
      caseCheck: cc ? { ...cc, linkedTicketStatus: ticketStatusOf(ctx, cc.linkedTicket) } : null,
      // Counts match the list the agent sees: prior contacts plus today's chat. Channels are counted by family ("WhatsApp self-service" and today's WhatsApp chat are one channel); today's chat counts on its own channel.
      summary: {
        contacts: contacts.length + (chat ? 1 : 0),
        channels: new Set([...contacts.map((c) => channelFamily(c.channel)), ...(chat ? [chat.channel] : [])]).size,
        // Whole days from the first prior contact to the demo's "today" (the date the seed gives to "Today"), so the number does not drift with the real clock.
        days: contacts.length ? Math.max(0, Math.round((Date.parse(`${DEMO_TODAY}T00:00:00Z`) - Date.parse(`${contacts[0].startedAt.slice(0, 10)}T00:00:00Z`)) / 86_400_000)) : 0,
      },
    });
  });
}
