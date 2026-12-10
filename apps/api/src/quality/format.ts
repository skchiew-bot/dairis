import { isSimulator } from "../auth/simulatorKey.js";
import type { FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { tokenFromCookie } from "../auth/sessions.js";
import { HttpError, type AppContext } from "../context.js";

const TZ = "Asia/Kuala_Lumpur";

const part = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...opts }).format(d);
const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);

/** "9:52 am" in Malaysia time. */
export const clock = (d: Date) => part(d, { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s?(AM|PM)/, (_, ap: string) => ` ${ap.toLowerCase()}`);
/** "2 Dec" in Malaysia time. */
export const dayMonth = (d: Date) => `${Number(part(d, { day: "numeric" }))} ${part(d, { month: "short" })}`;
export const isToday = (d: Date, now = new Date()) => ymd(d) === ymd(now);
/** "today 9:52 am" or "2 Dec 9:52 am". */
export const whenLabel = (iso: string, now = new Date()) => {
  const d = new Date(iso);
  return `${isToday(d, now) ? "today" : dayMonth(d)} ${clock(d)}`;
};

/** en-MY number: grouping, fixed decimals. */
export const fmt = (n: number, decimals = 0) => n.toLocaleString("en-MY", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
export const round = (n: number, decimals: number) => Math.round(n * 10 ** decimals) / 10 ** decimals;

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLabel = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** The signed-in agent's session, if the request carries one (Bearer token, cookie or ?token=). */
export function sessionOf(ctx: AppContext, req: FastifyRequest) {
  const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const token = bearer ?? (req.query as { token?: string } | undefined)?.token ?? tokenFromCookie(req.headers.cookie);
  return ctx.sessions.get(token);
}

/** Live Production stays closed until approved: a production session is refused while the flag is off. */
export function requireAllowedSession(ctx: AppContext, req: FastifyRequest) {
  const s = sessionOf(ctx, req);
  if (s?.mode === "production" && ctx.env.LIVE_PRODUCTION_ENABLED !== "true") throw new HttpError(403, "Live Production is not enabled. Use Simulator mode.");
  return s;
}

/** Display name of the signed-in agent, lower case ("chiew"); "simulator" for the chat simulator's key; "admin" otherwise (no /v1 route lets that through). */
export function actorOf(ctx: AppContext, req: FastifyRequest): string {
  const s = requireAllowedSession(ctx, req);
  if (!s) return isSimulator(ctx, req) ? "simulator" : "admin";
  const agent = ctx.db.select().from(schema.agents).where(eq(schema.agents.id, s.agentId)).get();
  return (agent?.name ?? s.agentId).toLowerCase();
}

export const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** Serialises async work so two requests cannot both create the same thing. */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}
