import { resolveSimulatorKey } from "./auth/simulatorKey.js";
import { registerAccess } from "./auth/access.js";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ZodError } from "zod";
import { loadScenarios } from "@dairis/scenarios";
import { openDb } from "@dairis/db";
import { HttpError, type AppContext, type AppEnv, type Db, type Sqlite } from "./context.js";
import { EventBus } from "./events/bus.js";
import { Sessions } from "./auth/sessions.js";
import { healthRoutes } from "./routes/health.js";
import { eventRoutes } from "./routes/events.js";
import { authRoutes } from "./routes/auth.js";
import { agentRoutes } from "./routes/agents.js";
import { webhookRoutes } from "./routes/webhook.js";
import { chatRoutes } from "./routes/chats.js";
import { settingsRoutes } from "./routes/settings.js";
import { whatsappCostRoutes } from "./routes/whatsappCost.js";
import { surveyRoutes } from "./routes/surveys.js";
import { evaluationRoutes } from "./routes/evaluations.js";
import { reviewRoutes } from "./routes/reviews.js";
import { metricsRoutes } from "./routes/metrics.js";
import { simulatorRoutes } from "./routes/simulator.js";
import { goldCaseRoutes } from "./routes/goldCases.js";
import { playbookRoutes } from "./routes/playbooks.js";
import { AiService, createLiveModels, createModels, thresholdFrom, type Models } from "./ai/service.js";
import { LiveArrivals } from "./live/arrivals.js";
import { makeEnrich } from "./live/enrich.js";
import { livePersonaScenarios } from "./live/world.js";
import { liveRoutes } from "./routes/live.js";
import { activityRoutes } from "./routes/activity.js";
import { pacingRoutes } from "./routes/pacing.js";
import { validationSettingsRoutes } from "./routes/validationSettings.js";
import { monitoringRoutes } from "./routes/monitoring.js";
import { demoRoutes } from "./routes/demo.js";
import { Engine } from "./airis/engine.js";
import { CORRELATION_HEADER } from "@dairis/contracts";
import { registerCorrelation } from "./observability/correlation.js";
import { registerRequestTiming } from "./observability/requests.js";
import { guardSettingsRoutes } from "./auth/permissions.js";
import { observabilityRoutes } from "./routes/observability.js";

export type App = FastifyInstance & { ctx: AppContext };

export interface BuildOptions {
  db?: Db;
  sqlite?: Sqlite;
  env?: AppEnv;
  logger?: boolean | { level: string };
  /** Tests only: replaces the models that serve e-wallet chats (a fake provider), so the live path runs without a key. */
  liveModels?: Models;
  /** Built web app (apps/web/dist). When set, the API serves it on its own port, as in the container. */
  webDistDir?: string;
  /** Tests only: told about every route as it is registered (the security sweep tries each one). */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

/** Builds the Airis API without listening, so tests can use app.inject. */
export async function buildApp(opts: BuildOptions = {}): Promise<App> {
  const opened = opts.db ? undefined : openDb();
  const ctx: AppContext = {
    db: opts.db ?? opened!.db,
    sqlite: opts.sqlite ?? opened?.sqlite,
    bus: new EventBus(),
    env: opts.env ?? {
      LIVE_PRODUCTION_ENABLED: process.env.LIVE_PRODUCTION_ENABLED,
      AI_PROVIDER: process.env.AI_PROVIDER,
      WEB_PORT: process.env.WEB_PORT,
      AI_CONFIDENCE_THRESHOLD: process.env.AI_CONFIDENCE_THRESHOLD,
      AIRIS_AUTO_DELAY_MS: process.env.AIRIS_AUTO_DELAY_MS,
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_PORT: process.env.SMTP_PORT,
      MAILPIT_API: process.env.MAILPIT_API,
      SURVEY_FROM: process.env.SURVEY_FROM,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
      ANTHROPIC_REFERENCE_MODEL: process.env.ANTHROPIC_REFERENCE_MODEL,
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
      ANTHROPIC_EFFORT: process.env.ANTHROPIC_EFFORT,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_MODEL: process.env.OPENAI_MODEL,
      OPENAI_REFERENCE_MODEL: process.env.OPENAI_REFERENCE_MODEL,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
      AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS,
      AI_RETRY_DELAY_MS: process.env.AI_RETRY_DELAY_MS,
      USD_TO_MYR: process.env.USD_TO_MYR,
      FREE_TEXT_MODE: process.env.FREE_TEXT_MODE,
      CHAT_REMINDERS: process.env.CHAT_REMINDERS,
      KEEP_WARM: process.env.KEEP_WARM,
      SEND_PAUSE: process.env.SEND_PAUSE,
      NEXT_STEP_CHECK: process.env.NEXT_STEP_CHECK,
      REPLY_CONSOLIDATION: process.env.REPLY_CONSOLIDATION,
      REPLY_CONSOLIDATION_MODE: process.env.REPLY_CONSOLIDATION_MODE,
      LIVE_USERNAME: process.env.LIVE_USERNAME,
      LIVE_PASSWORD_HASH: process.env.LIVE_PASSWORD_HASH,
      LIVE_AGENT_ID: process.env.LIVE_AGENT_ID,
      AI_PROVIDER_LIVE: process.env.AI_PROVIDER_LIVE,
      LIVE_MAX_CUSTOMERS: process.env.LIVE_MAX_CUSTOMERS,
      LIVE_DAILY_BUDGET_RM: process.env.LIVE_DAILY_BUDGET_RM,
      LIVE_ARRIVAL_MIN_SECONDS: process.env.LIVE_ARRIVAL_MIN_SECONDS,
      LIVE_ARRIVAL_MAX_SECONDS: process.env.LIVE_ARRIVAL_MAX_SECONDS,
      LIVE_PERSONA_ORDER: process.env.LIVE_PERSONA_ORDER,
      SIMULATOR_KEY: process.env.SIMULATOR_KEY,
      SIMULATOR_KEY_FILE: process.env.SIMULATOR_KEY_FILE,
    },
    sessions: new Sessions(),
    scenarios: loadScenarios(),
  } as AppContext;
  ctx.simulatorKey = resolveSimulatorKey(ctx.env, { inMemory: !!opts.db });
  // A real provider without its key falls back to mock (see GET /v1/meta); an unknown provider name fails fast.
  const liveModels = opts.liveModels ?? createLiveModels(ctx.env, livePersonaScenarios(ctx.scenarios), ctx.scenarios.live);
  ctx.ai = new AiService(ctx.db, createModels(ctx.env, ctx.scenarios.chats, ctx.scenarios.surveys, ctx.scenarios.gold), thresholdFrom(ctx.env), liveModels, makeEnrich(ctx));
  ctx.live = new LiveArrivals(ctx);
  ctx.engine = new Engine(ctx);

  const app = Fastify({ logger: opts.logger ?? false, forceCloseConnections: true });
  if (opts.onRoute) {
    const tell = opts.onRoute;
    app.addHook("onRoute", (route) => tell({ method: route.method, url: route.url }));
  }
  // Governance and observability (docs/behavioral-intelligence.md section 10). Root hooks first, so every route registered below gets them:
  // the correlation id, the request timing window, and settings.manage on every settings route that changes a value.
  registerCorrelation(app);
  registerRequestTiming(app, ctx);
  registerAccess(app, ctx);
  guardSettingsRoutes(app, ctx);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.statusCode).send(err.body ?? { error: err.message });
    if (err instanceof ZodError) return reply.status(500).send({ error: "Response did not match its contract" });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.status(status).send({ error: status < 500 ? (err as Error).message : "Something went wrong" });
  });
  const webRoot = opts.webDistDir ? resolve(opts.webDistDir) : undefined;
  if (webRoot) {
    if (!existsSync(resolve(webRoot, "index.html"))) throw new Error(`WEB_DIST_DIR has no index.html: ${webRoot}`);
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
  }
  // With the web app served here, unknown non-API GETs are app routes and get index.html; /v1 stays JSON.
  app.setNotFoundHandler((req, reply) => {
    if (webRoot && req.method === "GET" && !req.url.startsWith("/v1/")) return reply.type("text/html").sendFile("index.html");
    return reply.status(404).send({ error: "Not found" });
  });

  await app.register(cors, { origin: [`http://localhost:${ctx.env.WEB_PORT ?? 5173}`], methods: ["GET", "HEAD", "POST", "PUT", "OPTIONS"], exposedHeaders: [CORRELATION_HEADER] });
  await app.register(healthRoutes, ctx);
  await app.register(authRoutes, ctx);
  await app.register(agentRoutes, ctx);
  await app.register(webhookRoutes, ctx);
  await app.register(chatRoutes, ctx);
  await app.register(settingsRoutes, ctx);
  await app.register(whatsappCostRoutes, ctx);
  await app.register(surveyRoutes, ctx);
  await app.register(evaluationRoutes, ctx);
  await app.register(reviewRoutes, ctx);
  await app.register(metricsRoutes, ctx);
  await app.register(simulatorRoutes, ctx);
  await app.register(goldCaseRoutes, ctx);
  await app.register(playbookRoutes, ctx);
  await app.register(liveRoutes, ctx);
  await app.register(activityRoutes, ctx);
  await app.register(pacingRoutes, ctx);
  await app.register(validationSettingsRoutes, ctx);
  await app.register(monitoringRoutes, ctx);
  await app.register(observabilityRoutes, ctx);
  await app.register(demoRoutes, ctx);
  await app.register(eventRoutes, ctx);

  app.addHook("onClose", async () => {
    ctx.engine.stop();
    if (!opts.db) ctx.sqlite?.close();
  });
  return Object.assign(app, { ctx }) as unknown as App;
}
