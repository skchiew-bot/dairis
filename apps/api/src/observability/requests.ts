import type { FastifyInstance } from "fastify";
import type { World } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { tokenOf } from "../auth/sessions.js";
import { correlationOf } from "./correlation.js";

/**
 * API latency monitoring (docs/behavioral-intelligence.md section 10): an in-memory window of the last 15 minutes of requests.
 * Each sample keeps the route pattern (for example /v1/chats/:id), never the raw URL, so no id or query value is held.
 * The window is lost on restart; it is a live health view, not a record (audit_events is the record).
 */

export const WINDOW_MS = 15 * 60 * 1000;
/** A hard cap so a flood of requests cannot grow memory without bound. */
const MAX_SAMPLES = 50_000;
/** Long-lived streams are not requests to time. */
const SKIP_ROUTES = new Set(["/v1/events"]);

export interface RequestSample {
  /** Start of the request, epoch ms. */
  at: number;
  method: string;
  /** The route pattern, or "(no route)" for a 404 with no matching route. */
  route: string;
  status: number;
  ms: number;
  correlationId: string | null;
  /** The signed-in person, when there is one. */
  actor: string | null;
  /** The chat the route names (:id under /v1/chats), so the trace and the report can keep to the session's world. */
  chatId: string | null;
  /** The caller's session world, when signed in. */
  world: World | null;
}

export class RequestWindow {
  private samples: RequestSample[] = [];

  constructor(
    readonly windowMs = WINDOW_MS,
    private clock: () => number = () => Date.now(),
  ) {}

  /** Tests only: a fixed clock. */
  setClock(clock: () => number) {
    this.clock = clock;
  }

  now() {
    return this.clock();
  }

  record(sample: RequestSample) {
    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) this.samples.splice(0, this.samples.length - MAX_SAMPLES);
  }

  /** The samples inside the window, in the order they finished. Older ones are dropped (a sample's start can be earlier than the one before it). */
  recent(): RequestSample[] {
    const from = this.clock() - this.windowMs;
    if (this.samples.some((s) => s.at < from)) this.samples = this.samples.filter((s) => s.at >= from);
    return [...this.samples];
  }

  /** The newest samples first (the Demo Control Center's "last calls"). */
  last(limit = 20): RequestSample[] {
    return this.recent().slice(-limit).reverse();
  }

  byCorrelation(id: string): RequestSample[] {
    return this.recent().filter((s) => s.correlationId === id);
  }

  clear() {
    this.samples = [];
  }
}

const windows = new WeakMap<AppContext, RequestWindow>();

/** The request window of one app. */
export function requestWindowOf(ctx: AppContext): RequestWindow {
  let w = windows.get(ctx);
  if (!w) windows.set(ctx, (w = new RequestWindow()));
  return w;
}

/** Registers the onResponse hook on the root instance, before any route plugin. */
export function registerRequestTiming(app: FastifyInstance, ctx: AppContext) {
  const window = requestWindowOf(ctx);
  app.addHook("onResponse", (req, reply, done) => {
    const route = req.routeOptions?.url ?? "(no route)";
    if (!SKIP_ROUTES.has(route)) {
      const ms = Math.max(0, Math.round(reply.elapsedTime * 100) / 100);
      const params = (req.params ?? {}) as Record<string, unknown>;
      const chatId = /\/chats\/:id(\/|$)/.test(route) && typeof params.id === "string" ? params.id : null;
      const session = ctx.sessions.get(tokenOf(req));
      window.record({ at: window.now() - ms, method: req.method, route, status: reply.statusCode, ms, correlationId: correlationOf(req), actor: session?.agentId ?? null, chatId, world: session?.world ?? null });
    }
    done();
  });
}
