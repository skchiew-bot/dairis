import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { schema, openDb } from "@dairis/db";
import type { loadScenarios } from "@dairis/scenarios";
import type { EventBus } from "./events/bus.js";
import type { Sessions } from "./auth/sessions.js";
import type { AiService } from "./ai/service.js";
import type { Engine } from "./airis/engine.js";
import type { LiveArrivals } from "./live/arrivals.js";

export type Sqlite = ReturnType<typeof openDb>["sqlite"];
export type Db = BetterSQLite3Database<typeof schema>;

export interface AppEnv {
  LIVE_PRODUCTION_ENABLED?: string;
  /** The simulator's private key (auth/simulatorKey.ts). Unset: the key file beside the database, created once. */
  SIMULATOR_KEY?: string;
  /** Where that key file is kept, when not beside the database. */
  SIMULATOR_KEY_FILE?: string;
  /** Live sign-in (docs/live-ewallet.md section 1). The hash is scrypt$<saltHex>$<hashHex>; no plain password is stored anywhere. */
  LIVE_USERNAME?: string;
  LIVE_PASSWORD_HASH?: string;
  /** The demo person a Live sign-in opens as (default chiew). */
  LIVE_AGENT_ID?: string;
  /** The provider for every AI task of e-wallet chats (default: AI_PROVIDER). */
  AI_PROVIDER_LIVE?: string;
  /** New Live customers per day (default 12) and today's Live AI budget in RM (default 10). */
  LIVE_MAX_CUSTOMERS?: string | number;
  LIVE_DAILY_BUDGET_RM?: string | number;
  /** Seconds between two Live arrivals: the shortest and the longest (default 20 and 40). Tests and quick demos set them lower. */
  LIVE_ARRIVAL_MIN_SECONDS?: string | number;
  LIVE_ARRIVAL_MAX_SECONDS?: string | number;
  /** Optional comma-separated persona ids: Live arrivals cycle through them in order instead of the weighted pick (tests and filming). An unknown id fails at startup. */
  LIVE_PERSONA_ORDER?: string;
  AI_PROVIDER?: string;
  WEB_PORT?: string;
  /** Real providers (Phase 7). Keys live in the API process only; nothing here is ever logged or returned. */
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  ANTHROPIC_REFERENCE_MODEL?: string;
  ANTHROPIC_BASE_URL?: string;
  /** output_config.effort for Claude calls (default "low"). */
  ANTHROPIC_EFFORT?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  OPENAI_REFERENCE_MODEL?: string;
  OPENAI_BASE_URL?: string;
  /** Per-request timeout in ms (default 20000) and the wait before the one retry on 429 or 5xx (default 600). */
  AI_TIMEOUT_MS?: string | number;
  AI_RETRY_DELAY_MS?: string | number;
  /** USD to MYR for the cost meter (default 4.40, an assumption). */
  USD_TO_MYR?: string | number;
  /** "true" turns free-text mode on (default off). */
  FREE_TEXT_MODE?: string;
  /** "off" makes remindersEnabled default to false (the e2e stacks and unit tests). The setting itself can still be turned on. */
  CHAT_REMINDERS?: string;
  /** off: no Kept Warm messages to queued customers (the unit tests and the older test stacks). */
  KEEP_WARM?: string;
  /** "off" makes sendPauseSec default to 0, so there is no send pause (the e2e stacks and unit tests). The setting itself can still be changed. */
  SEND_PAUSE?: string;
  /** "off" makes the No Next Step setting default to false (the e2e stacks for the older specs and the unit tests). The setting itself can still be changed. */
  NEXT_STEP_CHECK?: string;
  /** "off" turns every reply consolidation queue off by default (the e2e stacks for specs 01 to 08 and the unit tests). Settings can still turn a queue on. */
  REPLY_CONSOLIDATION?: string;
  /** hold: the earlier automatic hold and merge (existing e2e stacks). Anything else: recommend mode (docs/behavioral-intelligence.md 5.7). */
  REPLY_CONSOLIDATION_MODE?: string;
  /** SSE heartbeat interval in ms (default 15000). */
  HEARTBEAT_MS?: number;
  /** Escalate to the reference model below this confidence (default 0.80). */
  AI_CONFIDENCE_THRESHOLD?: string | number;
  /** Pause before Airis acts on its own (Pulse Check, warnings), in ms (default 800; must stay under 2000). */
  AIRIS_AUTO_DELAY_MS?: string | number;
  /** Caira survey email: SMTP to Mailpit, read back through Mailpit's REST API. An empty SMTP_HOST switches sending off. */
  SMTP_HOST?: string;
  SMTP_PORT?: string | number;
  MAILPIT_API?: string;
  /** Address surveys are sent from and replies come back to. */
  SURVEY_FROM?: string;
}

export interface AppContext {
  db: Db;
  sqlite?: Sqlite;
  bus: EventBus;
  env: AppEnv;
  sessions: Sessions;
  /** The simulator's private key. Never logged, returned or audited. */
  simulatorKey: string;
  scenarios: ReturnType<typeof loadScenarios>;
  ai: AiService;
  engine: Engine;
  live: LiveArrivals;
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    /** A full response body to send instead of { error } (for example the 422 IdentifierFindings). */
    public body?: unknown,
  ) {
    super(message);
  }
}
