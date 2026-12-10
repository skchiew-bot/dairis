import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountSearchResponse, AirisPanel, ChatDetail, RevealResponse } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { detectType, mentionsIn, normalise } from "./chats/accountSearch.js";
import { createSimulator } from "../../simulator/src/simulator.js";
import { bearerFor, makeTestApp, PHONES, waPayload, ANONYMOUS, TEST_SIMULATOR_KEY } from "./testing.js";
import { useWorkbenchApp } from "./workbench.helpers.js";

const MEI = "C-1002";
const NADIA = "C-1001";
const TOKENS = ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: postcode]"];

afterEach(() => vi.restoreAllMocks());

describe("Find an Account: detection and matching rules", () => {
  it("detects each type, and calls anything else unknown", () => {
    const cases: Array<[string, string]> = [
      ["a@example.com", "email"],
      ["DEMO-103655", "ticket"],
      ["demo-103655", "ticket"],
      ["KM-30004411", "account_no"],
      ["950611-19-5084", "nric"],
      ["950611195084", "nric"],
      ["K00004120", "passport"],
      ["+60 12-000 4411", "phone"],
      ["012-000 4411", "phone"],
      ["60120004411", "phone"],
      ["hello", "unknown"],
      ["12345", "unknown"],
    ];
    for (const [q, t] of cases) expect([q, detectType(q)]).toEqual([q, t]);
  });

  it("compares phones on the national number, NRICs without dashes, and the rest case-blind", () => {
    expect(normalise("phone", "+60 12-000 4411")).toBe(normalise("phone", "012-000 4411"));
    expect(normalise("nric", "950611-19-5084")).toBe("950611195084");
    expect(normalise("email", " Lim.CheeKeong@Example.com ")).toBe("lim.cheekeong@example.com");
    expect(normalise("ticket", "demo-103655")).toBe("DEMO-103655");
  });

  it("finds an identifier in a customer's sentence as written, and does not read a phone as an NRIC", () => {
    expect(mentionsIn("Also, can you check my other line, 012-000 4411? The bill looks wrong.")).toMatchObject([{ type: "phone", text: "012-000 4411" }]);
    expect(mentionsIn("ref DEMO-103655 and KM-30004411")).toMatchObject([{ type: "account_no" }, { type: "ticket" }]);
    expect(mentionsIn("I am going to Tokyo next week, will my data work?")).toEqual([]);
  });
});

const h = useWorkbenchApp();
const { post, say, act } = h;

/** Mei Ling is in the chat and the agent is online. */
async function meiLingChat() {
  await h.online();
  await say(PHONES.meiLing, "My WiFi keeps dropping every evening.");
  await say(PHONES.meiLing, "Yes, I'm here.");
}
async function nadiaChat() {
  await h.online();
  await say(PHONES.nadia, "I'm going to Tokyo next week, will my data work?");
}
const search = async (id: string, body: object) => post(`/v1/chats/${id}/accounts/search`, body);
const found = async (id: string, body: object) => AccountSearchResponse.parse((await search(id, body)).json());
const add = (id: string, body: object) => post(`/v1/chats/${id}/inquiries`, body);
const checks = async (phone: string) => {
  for (const t of TOKENS) await say(phone, t);
};
/** A reveal needs a signed-in person: Chiew, whose chats these are. */
const reveal = async (id: string, body: object) => h.app.inject({ method: "POST", url: `/v1/chats/${id}/reveal`, payload: body, headers: await bearerFor(h.app, "chiew") });
const state = (id: string) => JSON.parse(h.chatRow(id).state) as { verifyOrder: number[]; activeInquiry: number };

describe("POST /v1/chats/{id}/accounts/search", () => {
  it("matches each type exactly, with masked values only, and flags the relation", async () => {
    await meiLingChat();
    const byPhone = await found(MEI, { query: "012-000 4411", type: "any" });
    expect(byPhone).toMatchObject({ type: "any", detectedType: "phone" });
    expect(byPhone.topics, "the topic names come from accounts.yaml, in order").toEqual(["Bill Query", "Network", "Roaming", "Plan Change", "Other"]);
    expect(byPhone.matches).toHaveLength(1);
    expect(byPhone.matches[0]).toMatchObject({ accountName: "Kirana Postpaid 98", accountNoMasked: "KM-••••4411", phoneMasked: "+60 12-••• 4411", relation: "same_owner", inquiryNumber: null });
    for (const [type, query] of [["phone", "+60 12-000 4411"], ["account_no", "km-30004411"], ["email", "MEI.LING.TAN.POSTPAID@example.com"], ["ticket", "DEMO-103655"]] as const) {
      const r = await found(MEI, { query, type });
      expect(r.type).toBe(type);
      expect(r.matches.length).toBeGreaterThan(0);
    }
    // the same NRIC holds her chat account (already inquiry 1) and the other line
    const byNric = await found(MEI, { query: "950611-19-5084", type: "nric" });
    expect(byNric.matches.map((m) => [m.accountName, m.relation, m.inquiryNumber]).sort()).toEqual([["Kirana Fibre 300", "in_this_chat", 1], ["Kirana Postpaid 98", "same_owner", null]]);
    // a different owner, found by passport
    const byPassport = await found(MEI, { query: "k00004120", type: "passport" });
    expect(byPassport.matches).toHaveLength(1);
    expect(byPassport.matches[0]).toMatchObject({ accountName: "Kirana Postpaid 129", relation: "third_party" });
    expect(JSON.stringify(byPassport)).not.toMatch(/K00004120|780903|000 7782|cheekeong/i);
    // nothing matches, or nothing is recognisable
    expect((await found(MEI, { query: "019-000 9999", type: "any" })).matches).toEqual([]);
    expect(await found(MEI, { query: "banana", type: "any" })).toMatchObject({ detectedType: "unknown", matches: [] });
    // an explicit chip overrides what Airis detected
    expect(await found(MEI, { query: "012-000 4411", type: "account_no" })).toMatchObject({ detectedType: "phone", matches: [] });
  });

  it("suggests a topic from the message the search was opened from, else the latest customer message", async () => {
    await meiLingChat();
    expect((await post("/v1/simulator/chats/C-1002/another-account")).statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    const detail = await h.chat(MEI);
    const msg = detail.messages.find((m) => m.accountHint)!;
    expect((await found(MEI, { query: "012-000 4411", type: "any" })).matches[0].suggestedTopic).toBe("Bill Query");
    expect((await found(MEI, { query: "012-000 4411", type: "any", messageId: msg.id })).matches[0].suggestedTopic).toBe("Bill Query");
    expect((await search(MEI, { query: "012-000 4411", type: "any", messageId: "msg-none" })).statusCode).toBe(404);
  });

  it("rejects a query shorter than 3 or longer than 64 characters", async () => {
    await meiLingChat();
    expect((await search(MEI, { query: "ab", type: "any" })).statusCode).toBe(400);
    expect((await search(MEI, { query: "x".repeat(65), type: "any" })).statusCode).toBe(400);
    expect((await search(MEI, { query: "0120004411", type: "fax" })).statusCode).toBe(400);
  });

  it("audits chat.account_search with counts only: the query is in no audit row and no log line", async () => {
    await meiLingChat();
    await search(MEI, { query: "012-000 4411", type: "any" });
    await search(MEI, { query: "KM-30005521", type: "account_no" });
    await search(MEI, { query: "nothing like it", type: "any" });
    const rows = h.audits("chat.account_search");
    expect(rows.map((r) => JSON.parse(r.payload!))).toEqual([
      { type: "any", detectedType: "phone", matches: 1 },
      { type: "account_no", detectedType: "account_no", matches: 1 },
      { type: "any", detectedType: "unknown", matches: 0 },
    ]);
    const everything = JSON.stringify(h.app.ctx.db.select().from(schema.auditEvents).all());
    for (const q of ["012-000 4411", "0120004411", "4411", "30005521", "KM-30005521", "nothing like it"]) expect(everything).not.toContain(q);
  });
});

describe("references", () => {
  it("answers 404 for a forged ref, an expired ref, and a ref from another chat, and adds nothing", async () => {
    await h.online();
    await say(PHONES.meiLing, "Hello");
    await say(PHONES.nadia, "Hello");
    const { matches } = await found(MEI, { query: "012-000 4411", type: "any" });
    expect((await add(MEI, { ref: "ref-forged", topic: "Bill Query" })).statusCode).toBe(404);
    expect((await add(NADIA, { ref: matches[0].ref, topic: "Bill Query" })).statusCode).toBe(404);
    const real = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(real + 10 * 60_000 + 1000);
    expect((await add(MEI, { ref: matches[0].ref, topic: "Bill Query" })).statusCode).toBe(404);
    vi.restoreAllMocks();
    expect(h.app.ctx.db.select().from(schema.chatInquiries).all()).toEqual([]);
    // a fresh search gives a working ref
    const fresh = (await found(MEI, { query: "012-000 4411", type: "any" })).matches[0].ref;
    expect((await add(MEI, { ref: fresh, topic: "Bill Query" })).statusCode).toBe(200);
  });

  it("refuses an unknown topic, and an account that is already an inquiry", async () => {
    await meiLingChat();
    const ref = (await found(MEI, { query: "012-000 4411", type: "any" })).matches[0].ref;
    expect((await add(MEI, { ref, topic: "Gossip" })).statusCode).toBe(400);
    expect((await add(MEI, { ref, topic: "Bill Query" })).statusCode).toBe(200);
    const again = (await found(MEI, { query: "012-000 4411", type: "any" })).matches[0];
    expect(again).toMatchObject({ relation: "in_this_chat", inquiryNumber: 2 });
    expect((await add(MEI, { ref: again.ref, topic: "Bill Query" })).statusCode).toBe(409);
  });
});

describe("adding, selecting and tagging inquiries", () => {
  it("starts with inquiry 1 only, derived from the chat", async () => {
    await meiLingChat();
    const c = await h.chat(MEI);
    expect(c.activeInquiry).toBe(1);
    expect(c.inquiries).toEqual([{ number: 1, topic: "WiFi Drops", accountName: "Kirana Fibre 300", accountNoMasked: "KM-••••2096", nameMasked: "Mei Ling T.", nricMasked: "950611-19-••••", phoneMasked: "+60 17-••• 2096", relation: "primary", verified: false, verifyPassed: 0, of: 3, verifyRequested: false, authorisation: "not_needed", sourceMessageId: null }]);
    expect((await h.panel(MEI)).inquiry).toBeNull();
    expect(h.app.ctx.db.select().from(schema.chatInquiries).all()).toEqual([]);
    expect(c.messages.every((m) => m.inquiry === null && m.accountHint === null)).toBe(true);
  });

  it("hints an unknown account in the customer's message, adds it, tags that message and selects the new inquiry", async () => {
    await meiLingChat();
    const sent = await post("/v1/simulator/chats/C-1002/another-account");
    expect(sent.statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    const before = await h.chat(MEI);
    const msg = before.messages.find((m) => m.accountHint)!;
    expect(msg.text).toContain("012-000 4411");
    expect(msg.accountHint).toEqual({ query: "012-000 4411", type: "phone" });
    expect(before.messages.filter((m) => m.accountHint)).toHaveLength(1);

    const ref = (await found(MEI, { query: msg.accountHint!.query, type: "any", messageId: msg.id })).matches[0].ref;
    const added = ChatDetail.parse((await add(MEI, { ref, topic: "Bill Query", messageId: msg.id })).json());
    expect(added.activeInquiry).toBe(2);
    expect(added.inquiries.map((i) => [i.number, i.topic, i.relation, i.accountName, i.authorisation])).toEqual([[1, "WiFi Drops", "primary", "Kirana Fibre 300", "not_needed"], [2, "Bill Query", "same_owner", "Kirana Postpaid 98", "not_needed"]]);
    expect(added.inquiries[1]).toMatchObject({ sourceMessageId: msg.id, verified: false, verifyPassed: 0, of: 3, verifyRequested: false });
    const tagged = added.messages.find((m) => m.id === msg.id)!;
    expect(tagged.inquiry).toBe(2);
    expect(tagged.accountHint).toBeNull(); // the source message is no longer hinted
    expect(added.messages.filter((m) => m.inquiry !== null)).toHaveLength(1);
    expect(h.audits("chat.inquiry_added").map((a) => JSON.parse(a.payload!))).toEqual([{ number: 2, relation: "same_owner", topic: "Bill Query", customerId: "cus-acc-30004411" }]);

    // the panel for the active inquiry: its card and its topic's brief, and no playbook
    const p = await h.panel(MEI);
    expect(p.inquiry).toMatchObject({ number: 2, title: "Inquiry 2 · Verify First", topic: "Bill Query", relation: "same_owner", passed: 0, of: 3, verified: false, authorisation: "not_needed", nextAction: "verify_identity" });
    expect(p.inquiry!.steps).toEqual([{ id: "checks", label: "Identity Checks", done: false }]);
    expect(p.brief).toMatchObject({ now: "Bill Query on Kirana Postpaid 98", next: { text: "Verify, then check the bill", source: "airis" }, article: { title: "Reading Your Postpaid Bill" }, playbook: null, classification: null });

    // selecting inquiry 1 gives the usual panel back; selecting 2 again audits again
    const one = AirisPanel.parse((await post(`/v1/chats/${MEI}/inquiries/active`, { number: 1 })).json());
    expect(one.inquiry).toBeNull();
    expect((await h.chat(MEI)).activeInquiry).toBe(1);
    expect((await post(`/v1/chats/${MEI}/inquiries/active`, { number: 2 })).statusCode).toBe(200);
    expect(h.audits("chat.inquiry_selected").map((a) => JSON.parse(a.payload!))).toEqual([{ number: 1 }, { number: 2 }]);
    expect((await post(`/v1/chats/${MEI}/inquiries/active`, { number: 5 })).statusCode).toBe(404);
  });

  it("does not hint an account the chat already holds, and hints Nadia's husband's line", async () => {
    await nadiaChat();
    expect((await h.chat(NADIA)).messages.every((m) => m.accountHint === null)).toBe(true);
    await say(PHONES.nadia, "My own number is +60 12-000 0123, same account.");
    expect((await h.chat(NADIA)).messages.every((m) => m.accountHint === null)).toBe(true);
    expect((await post("/v1/simulator/chats/C-1001/another-account")).statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    expect((await h.chat(NADIA)).messages.filter((m) => m.accountHint).map((m) => m.accountHint)).toEqual([{ query: "016-000 5521", type: "phone" }]);
  });
});

describe("identity checks and reveal, per inquiry", () => {
  /** Mei Ling with inquiry 2 added (same owner). */
  async function withSecond() {
    await meiLingChat();
    const ref = (await found(MEI, { query: "KM-30004411", type: "account_no" })).matches[0].ref;
    expect((await add(MEI, { ref, topic: "Bill Query" })).statusCode).toBe(200);
  }

  it("answers 403 on reveal until that inquiry is verified, then 200 with the value; inquiry 1 stays locked", async () => {
    await withSecond();
    const denied = await reveal(MEI, { field: "name", inquiry: 2 });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error ?? denied.body).toContain("verify_identity_required");
    expect((await reveal(MEI, { field: "name", inquiry: 9 })).statusCode).toBe(404);

    const asked = await post(`/v1/chats/${MEI}/actions`, { type: "verify_identity", inquiry: 2 });
    expect(asked.statusCode).toBe(200);
    const panel = AirisPanel.parse(asked.json().panel);
    expect(panel.inquiry).toMatchObject({ number: 2, nextAction: null, passed: 0 });
    const q = (await h.chat(MEI)).messages.at(-1)!;
    expect(q).toMatchObject({ sender: "airis", inquiry: 2 });
    expect(q.tag).toMatch(/^Airis to Customer · Verify Identity, Sent for /);
    expect(q.text).toContain("Kirana Postpaid 98");
    expect(q.text).toContain("+60 12-••• 4411");
    expect(q.text).not.toMatch(/000 4411/);
    expect(JSON.parse(h.audits("chat.action.verify_identity").at(-1)!.payload!)).toMatchObject({ result: "requested", inquiry: 2 });
    // asking again changes nothing
    await post(`/v1/chats/${MEI}/actions`, { type: "verify_identity", inquiry: 2 });
    expect(h.app.ctx.db.select().from(schema.messages).all().filter((m) => m.inquiry === 2)).toHaveLength(1);

    await say(PHONES.meiLing, TOKENS[0]);
    await say(PHONES.meiLing, TOKENS[1]);
    expect((await reveal(MEI, { field: "name", inquiry: 2 })).statusCode).toBe(403);
    expect((await h.panel(MEI)).inquiry).toMatchObject({ passed: 2, verified: false });
    await say(PHONES.meiLing, TOKENS[2]);
    expect(h.audits("airis.inquiry_verified").map((a) => JSON.parse(a.payload!))).toEqual([{ number: 2, passed: 3, of: 3, method: "airis", values: "tokens only" }]);
    expect(h.events.some((e) => e.type === "airis.verified" && e.inquiry === 2)).toBe(true);
    // The inbox preview never shows an answer's code word.
    const inbox = (await h.app.inject({ method: "GET", url: "/v1/chats" })).json() as { chats: { id: string; lastMessage: { text: string } | null }[] };
    expect(inbox.chats.find((c) => c.id === MEI)?.lastMessage?.text).toBe("Answered an identity check");
    const panel2 = await h.panel(MEI);
    expect(panel2.inquiry).toMatchObject({ title: "Inquiry 2 · Verified", verified: true, passed: 3, nextAction: null });
    expect(panel2.brief).toMatchObject({ soFar: ["Identity verified"], next: { text: "Check the bill with the customer" } });

    const ok = RevealResponse.parse((await reveal(MEI, { field: "name", inquiry: 2 })).json());
    expect(ok).toMatchObject({ field: "name", value: "Tan Mei Ling", ttlSeconds: 3 });
    // inquiry 1 (and the default) are still locked, and the chat is not marked verified
    expect((await reveal(MEI, { field: "name" })).statusCode).toBe(403);
    expect((await reveal(MEI, { field: "name", inquiry: 1 })).statusCode).toBe(403);
    expect(h.chatRow(MEI).verified).toBe(false);
    // one field at a time, per chat, and the audits never hold the value
    const second = RevealResponse.parse((await reveal(MEI, { field: "phone", inquiry: 2 })).json());
    expect(second.value).toBe("+60 12-000 4411");
    const revealed = h.audits("chat.field_revealed").map((a) => JSON.parse(a.payload!));
    expect(revealed.at(-1)).toMatchObject({ field: "phone", endedPrevious: "name", inquiry: 2, customerId: "cus-acc-30004411" });
    const allAudit = JSON.stringify(h.app.ctx.db.select().from(schema.auditEvents).all());
    expect(allAudit).not.toMatch(/000 4411|Tan Mei Ling|950611-19-5084/);
    expect(h.audits("chat.reveal_denied").map((a) => JSON.parse(a.payload!)).slice(0, 2)).toEqual([
      { field: "name", reason: "verify_identity_required", inquiry: 2 },
      { field: "name", reason: "verify_identity_required", inquiry: 2 },
    ]);
  });

  it("counts token answers toward the most recently requested inquiry that is not verified, and tags them", async () => {
    await withSecond();
    await act(MEI, "verify_identity"); // inquiry 1 first
    await post(`/v1/chats/${MEI}/actions`, { type: "verify_identity", inquiry: 2 });
    expect(state(MEI).verifyOrder).toEqual([1, 2]);
    await say(PHONES.meiLing, TOKENS[0]);
    await say(PHONES.meiLing, TOKENS[1]);
    let c = await h.chat(MEI);
    expect(c.inquiries.map((i) => [i.number, i.verifyPassed])).toEqual([[1, 0], [2, 2]]);
    await say(PHONES.meiLing, TOKENS[2]);
    c = await h.chat(MEI);
    expect(c.inquiries.map((i) => [i.number, i.verified])).toEqual([[1, false], [2, true]]);
    // inquiry 2 is done, so the next answers count for inquiry 1, as they do today
    await checks(PHONES.meiLing);
    c = await h.chat(MEI);
    expect(c.inquiries.map((i) => [i.number, i.verified, i.verifyPassed])).toEqual([[1, true, 3], [2, true, 3]]);
    expect(c.verified).toBe(true);
    const tagOf = c.messages.filter((m) => m.verificationCheck).map((m) => m.inquiry);
    expect(tagOf).toEqual([2, 2, 2, 1, 1, 1]);
    expect(RevealResponse.parse((await reveal(MEI, { field: "nric" })).json()).value).toBe("950611-19-5084");
  });

  it("keeps an inquiry 1 chat exactly as before: answers untagged, one verified audit, no inquiry audit", async () => {
    await nadiaChat();
    await say(PHONES.nadia, "Yes, I'm here.");
    await act(NADIA, "verify_identity");
    await checks(PHONES.nadia);
    const c = await h.chat(NADIA);
    expect(c.verified).toBe(true);
    expect(c.messages.every((m) => m.inquiry === null)).toBe(true);
    expect(h.audits("airis.verified")).toHaveLength(1);
    expect(h.audits("airis.inquiry_verified")).toHaveLength(0);
    expect(JSON.parse(h.audits("chat.action.verify_identity")[0].payload!)).not.toHaveProperty("inquiry");
    expect(RevealResponse.parse((await reveal(NADIA, { field: "name" })).json()).value).toBe("Nadia Aziz");
  });
});

describe("a different owner's account", () => {
  async function withHusband() {
    await nadiaChat();
    expect((await post("/v1/simulator/chats/C-1001/another-account")).statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    const hit = (await found(NADIA, { query: "016-000 5521", type: "any" })).matches[0];
    expect(hit).toMatchObject({ accountName: "Kirana Postpaid 68", relation: "third_party", suggestedTopic: "Roaming" });
    expect((await add(NADIA, { ref: hit.ref, topic: "Roaming" })).statusCode).toBe(200);
  }

  it("needs authorisation first: 409 on verify, then request, simulated approval, checks and reveal", async () => {
    await withHusband();
    let p = await h.panel(NADIA);
    expect(p.inquiry).toMatchObject({ number: 2, title: "Inquiry 2 · Authorisation First", relation: "third_party", authorisation: "not_needed", nextAction: "request_authorisation" });
    expect(p.inquiry!.steps).toEqual([{ id: "authorisation", label: "Account Holder Authorises", done: false }, { id: "checks", label: "Identity Checks", done: false }]);
    expect(p.brief).toMatchObject({ now: "Roaming on Kirana Postpaid 68", article: { id: "KB-3101" } });

    const early = await post(`/v1/chats/${NADIA}/actions`, { type: "verify_identity", inquiry: 2 });
    expect(early.statusCode).toBe(409);
    expect(early.body).toContain("authorisation_required");
    expect((await reveal(NADIA, { field: "name", inquiry: 2 })).statusCode).toBe(403);
    expect((await post(`/v1/chats/${NADIA}/actions`, { type: "request_authorisation", inquiry: 1 })).statusCode).toBe(409);
    const customerFacing = h.messageCount(NADIA);

    // request: an internal note for the agent, never a message to the customer
    const req = await post(`/v1/chats/${NADIA}/actions`, { type: "request_authorisation", inquiry: 2 });
    expect(req.statusCode).toBe(200);
    p = AirisPanel.parse(req.json().panel);
    expect(p.inquiry).toMatchObject({ authorisation: "requested", nextAction: null });
    const note = (await h.chat(NADIA)).messages.at(-1)!;
    expect(h.messageCount(NADIA)).toBe(customerFacing + 1);
    expect(note).toMatchObject({ sender: "airis", inquiry: 2, customerFacing: false });
    expect(note.tag).not.toMatch(/^Airis to Customer/);
    // the transcript puts company-side messages on the right: the Airis greeting reached the customer, the note did not
    const msgs = (await h.chat(NADIA)).messages;
    expect(msgs.find((m) => m.tag?.startsWith("Airis to Customer · Pulse Check Greeting"))).toMatchObject({ sender: "airis", customerFacing: true });
    expect(msgs.filter((m) => m.sender !== "airis").every((m) => m.customerFacing)).toBe(true);
    expect(note.text).toContain("+60 16-••• 5521");
    expect(h.app.ctx.db.select().from(schema.waServiceMessages).all().some((m) => m.text === note.text)).toBe(false);
    expect(h.audits("chat.inquiry_authorisation_requested")).toHaveLength(1);
    expect((await post(`/v1/chats/${NADIA}/actions`, { type: "verify_identity", inquiry: 2 })).statusCode).toBe(409);

    // the simulated holder approves
    const turn = (await h.app.inject(`/v1/simulator/chats/${NADIA}/inquiry-turn`)).json();
    expect(turn).toEqual({ action: "authorise", inquiry: 2 });
    const ok = await post(`/v1/simulator/chats/${NADIA}/inquiries/2/authorise`);
    expect(ok.json()).toEqual({ chatId: NADIA, number: 2, authorisation: "granted" });
    expect(JSON.parse(h.audits("inquiry.authorisation_granted")[0].payload!)).toMatchObject({ inquiry: 2, method: "simulated_holder_approval" });
    expect((await post(`/v1/simulator/chats/${NADIA}/inquiries/2/authorise`)).statusCode).toBe(409);
    p = await h.panel(NADIA);
    expect(p.inquiry).toMatchObject({ title: "Inquiry 2 · Verify First", authorisation: "granted", nextAction: "verify_identity" });
    expect(p.inquiry!.steps.map((s) => s.done)).toEqual([true, false]);
    expect((await reveal(NADIA, { field: "name", inquiry: 2 })).statusCode).toBe(403);

    // checks, answered by the simulated customer one token at a time
    expect((await post(`/v1/chats/${NADIA}/actions`, { type: "verify_identity", inquiry: 2 })).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) {
      const t = (await h.app.inject(`/v1/simulator/chats/${NADIA}/inquiry-turn`)).json();
      expect(t).toEqual({ action: "answer", inquiry: 2, text: TOKENS[i] });
      await say(PHONES.nadia, t.text);
    }
    expect((await h.app.inject(`/v1/simulator/chats/${NADIA}/inquiry-turn`)).json()).toEqual({ action: "none" });
    expect(RevealResponse.parse((await reveal(NADIA, { field: "name", inquiry: 2 })).json()).value).toBe("Ahmad Faizal bin Hassan");
    expect((await reveal(NADIA, { field: "name" })).statusCode).toBe(403);
  });

  it("refuses to request authorisation for the same owner", async () => {
    await meiLingChat();
    const ref = (await found(MEI, { query: "KM-30004411", type: "account_no" })).matches[0].ref;
    await add(MEI, { ref, topic: "Bill Query" });
    expect((await post(`/v1/chats/${MEI}/actions`, { type: "request_authorisation", inquiry: 2 })).statusCode).toBe(409);
  });
});

describe("the presenter control and Live Production", () => {
  it("tells the web whether the chat's scenario has another-account line (anotherAccountDemo)", async () => {
    await h.online();
    await say(PHONES.meiLing, "My WiFi keeps dropping every evening.");
    await say(PHONES.jason, "Hello, where is my SIM?");
    expect((await h.chat(MEI)).anotherAccountDemo).toBe(true);
    const jason = (await h.app.inject("/v1/chats")).json().chats.find((c: { customerName: string }) => /^J/.test(c.customerName));
    expect((await h.chat(jason.id)).anotherAccountDemo).toBe(false);
  });

  it("sends the scenario's line through the webhook and audits it; refuses a chat with no other account or no agent", async () => {
    await h.online();
    await say(PHONES.priya, "Hello");
    expect((await post("/v1/simulator/chats/C-1004/another-account")).statusCode).toBe(409);
    expect((await post("/v1/simulator/chats/C-9999/another-account")).statusCode).toBe(404);
    await say(PHONES.meiLing, "Hello");
    const r = await post("/v1/simulator/chats/C-1002/another-account");
    expect(r.statusCode).toBe(200);
    const last = (await h.chat(MEI)).messages.at(-1)!;
    expect(last).toMatchObject({ sender: "customer", id: r.json().messageId });
    expect(last.text).toBe("Also, can you check my other line, 012-000 4411? The bill looks wrong.");
    expect(h.audits("simulator.another_account")).toHaveLength(1);
  });

  it("works with Wi-Fi off: the Mock provider and the in-process webhook need no network", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error("offline"))) as typeof fetch;
    try {
      await meiLingChat();
      expect((await post("/v1/simulator/chats/C-1002/another-account")).statusCode).toBe(200);
      expect((await found(MEI, { query: "012-000 4411", type: "any" })).matches).toHaveLength(1);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("blocks every simulator route in Live Production, with or without a session", async () => {
    const app = await makeTestApp({ LIVE_PRODUCTION_ENABLED: "true", AIRIS_AUTO_DELAY_MS: 0 });
    try {
      await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
      await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.meiLing, "Hello", "lp-1") });
      await app.ctx.engine.settled();
      const token = app.ctx.sessions.create("chiew", "production", "ewallet").token;
      const routes: Array<[string, string]> = [["POST", "/v1/simulator/chats/C-1002/another-account"], ["GET", "/v1/simulator/chats/C-1002/inquiry-turn"], ["POST", "/v1/simulator/chats/C-1002/inquiries/2/authorise"]];
      for (const [method, url] of routes) {
        expect((await app.inject({ method: method as "GET", url, headers: ANONYMOUS })).statusCode).toBe(401);
        expect((await app.inject({ method: method as "GET", url, headers: { ...ANONYMOUS, authorization: `Bearer ${token}` } })).statusCode).toBe(403);
      }
      const actions = app.ctx.db.select().from(schema.auditEvents).all().map((a) => a.action);
      expect(actions).not.toContain("simulator.another_account");
      expect(actions).not.toContain("inquiry.authorisation_granted");
    } finally {
      await app.close();
    }
  });
});

describe("the simulator process and an added inquiry", () => {
  it("approves a requested authorisation and answers the checks of an added inquiry, one token at a time", async () => {
    await nadiaChat(); // the agent is online before the simulator starts, so it plays no scripted arrivals
    await h.app.listen({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${(h.app.server.address() as { port: number }).port}`;
    const sim = createSimulator({ apiUrl: base, key: () => TEST_SIMULATOR_KEY, timings: { arrivalMs: 100000, replyMinMs: 30, replyMaxMs: 30, gapMs: 5, reconnectMs: 50 } });
    await sim.start();
    const until = async (check: () => boolean, label: string) => {
      const end = Date.now() + 8000;
      while (Date.now() < end) {
        if (check()) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    try {
      expect((await post("/v1/simulator/chats/C-1001/another-account")).statusCode).toBe(200);
      const ref = (await found(NADIA, { query: "016-000 5521", type: "any" })).matches[0].ref;
      expect((await add(NADIA, { ref, topic: "Roaming" })).statusCode).toBe(200);
      await post(`/v1/chats/${NADIA}/actions`, { type: "request_authorisation", inquiry: 2 });
      await until(() => h.audits("inquiry.authorisation_granted").length === 1, "the simulated approval");
      await post(`/v1/chats/${NADIA}/actions`, { type: "verify_identity", inquiry: 2 });
      await until(() => h.audits("airis.inquiry_verified").length === 1, "the three answers");
      const c = await h.chat(NADIA);
      expect(c.inquiries[1]).toMatchObject({ verified: true, verifyPassed: 3, authorisation: "granted" });
      expect(c.messages.filter((m) => m.verificationCheck && m.inquiry === 2)).toHaveLength(3);
      expect(RevealResponse.parse((await reveal(NADIA, { field: "phone", inquiry: 2 })).json()).value).toBe("+60 16-000 5521");
    } finally {
      sim.stop();
    }
  });
});
