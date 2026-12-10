import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { CORRELATION_HEADER, CorrelationId } from "@dairis/contracts";

/**
 * Correlation ids (docs/behavioral-intelligence.md section 10).
 * Every request carries one: the caller's x-correlation-id when it is valid, else a new cor-<uuid>. It is set on the response and held in
 * AsyncLocalStorage for the request's whole async life, so writeAudit and the AI service read it without their callers passing it.
 * Work that starts outside a request (the scheduler tick) runs under its own sys-<uuid>.
 */

interface CorrelationStore {
  id: string;
}

const als = new AsyncLocalStorage<CorrelationStore>();
const STORE = Symbol("dairis.correlation");

type WithStore = FastifyRequest & { [STORE]?: CorrelationStore };

export const newCorrelationId = () => `cor-${randomUUID()}`;
/** For background work that no request started: one per scheduler tick or per task. */
export const systemCorrelationId = () => `sys-${randomUUID()}`;

/** The correlation id of the work running now, or null outside any request or background task. */
export function currentCorrelationId(): string | null {
  return als.getStore()?.id ?? null;
}

/** Runs fn (and everything it starts) under the given id. */
export function runWithCorrelation<T>(id: string, fn: () => T): T {
  return als.run({ id }, fn);
}

/** Runs background work under its own sys- id, unless it already runs inside a request or task (then that id is kept). */
export function runAsSystem<T>(fn: () => T): T {
  return als.getStore() ? fn() : runWithCorrelation(systemCorrelationId(), fn);
}

/** The id of a request, as the hook set it. */
export function correlationOf(req: FastifyRequest): string | null {
  return (req as WithStore)[STORE]?.id ?? null;
}

/** The caller's id when it matches CorrelationId; anything else (missing, too long, odd characters, repeated header) gets a new one. */
export function acceptCorrelationId(header: unknown): string {
  return typeof header === "string" && CorrelationId.safeParse(header).success ? header : newCorrelationId();
}

/**
 * Registers the hooks on the root instance, before any route plugin, so every route gets them.
 * onRequest enters the store; preValidation enters it again because Fastify runs the body parser's continuation (and so the
 * handler) from the request stream's events, which do not keep the async context (the same fix as @fastify/request-context).
 */
export function registerCorrelation(app: FastifyInstance) {
  app.addHook("onRequest", (req, reply, done) => {
    const store: CorrelationStore = { id: acceptCorrelationId(req.headers[CORRELATION_HEADER]) };
    (req as WithStore)[STORE] = store;
    reply.header(CORRELATION_HEADER, store.id);
    als.run(store, done);
  });
  app.addHook("preValidation", (req, _reply, done) => {
    const store = (req as WithStore)[STORE];
    if (store) als.run(store, done);
    else done();
  });
}
