import { randomUUID } from "node:crypto";
import type { Db } from "../context.js";
import { schema } from "@dairis/db";
import { currentCorrelationId } from "../observability/correlation.js";

/** Last line of defence: personal values must never reach audit_events, even by mistake. */
export function redact(text: string): string {
  return text
    .replace(/\b\d{6}-\d{2}-\d{4}\b/g, "[nric]")
    .replace(/\+?60[\d\s-]{8,}\d/g, "[phone]");
}

export interface AuditInput {
  actor: string;
  action: string;
  target?: string | null;
  /** Ids, counts and masked values only. */
  payload?: Record<string, unknown>;
}

/** Writes one audit_events row and returns its id. The row carries the correlation id of the request or background task that wrote it. */
export function writeAudit(db: Db, input: AuditInput): string {
  const id = `aud-${randomUUID()}`;
  db.insert(schema.auditEvents)
    .values({
      id,
      actor: input.actor,
      action: input.action,
      target: input.target ?? null,
      payload: input.payload ? redact(JSON.stringify(input.payload)) : null,
      at: new Date().toISOString(),
      correlationId: currentCorrelationId(),
    })
    .run();
  return id;
}
