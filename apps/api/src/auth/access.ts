import type { FastifyInstance } from "fastify";
import { HttpError, type AppContext } from "../context.js";
import { sessionOf } from "../quality/format.js";
import { isSimulator } from "./simulatorKey.js";

/**
 * Who may call each /v1 route. Every route not listed here needs a signed-in session ("session"), so a new route is closed until it
 * is listed. Checked once, before the body is read, for every request; the routes' own checks (permissions, worlds, Live Production)
 * still apply after this.
 *
 * - public: no credentials. Sign-in, what the sign-in page reads, and the display settings it loads before anyone signs in.
 * - simulator: the simulator's private key only (x-simulator-key). The channel webhooks (the simulator plays the WhatsApp Cloud API,
 *   the Live Chat widget and the mail gateway, which would sign their own webhooks) and the customer turns, which carry a fictional
 *   Live customer's full phone and name and can start model calls. A person's session is not enough.
 * - simulator_or_session: the key, or a signed-in session. Reads the simulator needs, and the demo controls a presenter also uses.
 */
export type Access = "public" | "simulator" | "simulator_or_session" | "session";

export const ROUTE_ACCESS: Record<string, Access> = {
  "GET /v1/meta": "public",
  "POST /v1/auth/demo": "public",
  "POST /v1/auth/live": "public",
  "GET /v1/auth/session": "public",
  "POST /v1/auth/sign-out": "public",
  "GET /v1/auth/demo-users": "public",
  "GET /v1/settings": "public",

  "POST /v1/channels/whatsapp/webhook": "simulator",
  "POST /v1/channels/live-chat/webhook": "simulator",
  "POST /v1/channels/email/inbound": "simulator",
  "POST /v1/simulator/customer-turn": "simulator",
  "POST /v1/simulator/survey-reply": "simulator",
  "POST /v1/simulator/live/next": "simulator",
  "POST /v1/simulator/live/chase": "simulator",

  "GET /v1/events": "simulator_or_session",
  "GET /v1/demo/run": "simulator_or_session",
  "GET /v1/chats": "simulator_or_session",
  "GET /v1/chats/:id": "simulator_or_session",
  "GET /v1/chats/:id/airis": "simulator_or_session",
  "POST /v1/simulator/chats/:id/quiet": "simulator_or_session",
  "POST /v1/simulator/chats/:id/another-account": "simulator_or_session",
  "GET /v1/simulator/chats/:id/inquiry-turn": "simulator_or_session",
  "GET /v1/simulator/chats/:id/articulator-turn": "simulator_or_session",
  "POST /v1/simulator/chats/:id/inquiries/:number/authorise": "simulator_or_session",
  "POST /v1/simulator/email": "simulator_or_session",
};

/** The access rule for a route. HEAD follows its GET route. */
export const accessOf = (method: string, url: string): Access => ROUTE_ACCESS[`${method === "HEAD" ? "GET" : method} ${url}`] ?? "session";

export function registerAccess(app: FastifyInstance, ctx: AppContext) {
  app.addHook("onRequest", async (req) => {
    const url = req.routeOptions.url;
    // Static web files, /health, the CORS preflight and unknown routes (a JSON 404) are not /v1 routes with a rule.
    if (!url || !url.startsWith("/v1/") || req.method === "OPTIONS") return;
    const access = accessOf(req.method, url);
    if (access === "public") return;
    const simulator = isSimulator(ctx, req);
    if (access === "simulator") {
      if (!simulator) throw new HttpError(401, "Only the chat simulator may call this route");
      return;
    }
    if (simulator && access === "simulator_or_session") return;
    if (!sessionOf(ctx, req)) throw new HttpError(401, "Sign in first");
  });
}
