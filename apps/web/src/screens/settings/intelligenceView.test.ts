import { describe, expect, it } from "vitest";
import { PACING_DEFAULTS, PacingSettings, VALIDATION_DEFAULTS, ValidationCriterion, WhatsAppRateSettings } from "@dairis/contracts";
import { titleCase } from "../../ui/copy";
import { ACTION_OPTIONS, CRITERIA, MODE_OPTIONS, OPTIMIZATION_CAPTION, changedCriteria, pacingBody, pacingForm, ratesBody, ratesForm, settingsError } from "./intelligenceView";

describe("Response Validation card", () => {
  it("has one row per contract criterion, labels in Title Case, captions in sentence case", () => {
    expect(CRITERIA.map((c) => c.key)).toEqual(ValidationCriterion.options);
    for (const c of CRITERIA) {
      expect(c.label).toBe(titleCase(c.label));
      expect(c.caption.charAt(0)).toBe(c.caption.charAt(0).toUpperCase());
    }
    expect(ACTION_OPTIONS.map((o) => o.label)).toEqual(["Off", "Guidance", "Warning", "Hard Stop"]);
  });
  it("counts the criteria a save would change", () => {
    const form = { ...VALIDATION_DEFAULTS.actions, survey_solicitation: "warn" as const, redundancy: "off" as const };
    expect(changedCriteria(VALIDATION_DEFAULTS.actions, form)).toEqual(["redundancy", "survey_solicitation"]);
  });
});

describe("Conversation Pacing card", () => {
  it("round-trips the defaults (Live Chat the same as WhatsApp)", () => {
    const f = pacingForm(PACING_DEFAULTS);
    expect(f.sameAsWhatsApp).toBe(true);
    const r = pacingBody(f);
    expect(r.ok && PacingSettings.parse(r.body)).toEqual(PACING_DEFAULTS);
  });
  it("sends a Live Chat cooldown of its own, and the burst guard off", () => {
    const r = pacingBody({ ...pacingForm(PACING_DEFAULTS), sameAsWhatsApp: false, liveChatPauseSec: "20", burstGuard: false });
    expect(r.ok && r.body).toMatchObject({ liveChatPauseSec: 20, burstGuard: "off" });
  });
  it("asks for the Live Chat cooldown rather than sending null, which means the same as WhatsApp", () => {
    const r = pacingBody({ ...pacingForm(PACING_DEFAULTS), sameAsWhatsApp: false, liveChatPauseSec: " " });
    expect(r.ok).toBe(false);
  });
  it("leaves the ranges to the API", () => {
    const r = pacingBody({ ...pacingForm(PACING_DEFAULTS), burstSettleSec: "99" });
    expect(r.ok && r.body.burstSettleSec).toBe(99);
  });
});

describe("Message Optimization and WhatsApp Rates cards", () => {
  it("says Recommend holds nothing", () => {
    expect(OPTIMIZATION_CAPTION).toMatch(/ · Recommend holds nothing$/);
    expect(MODE_OPTIONS.map((m) => m.label)).toEqual(["Recommend", "Automatic Hold"]);
  });
  it("round-trips the rates", () => {
    const s = { ratePerMessageRm: 0.0564, freePerNumberPerMonth: 1000 };
    expect(WhatsAppRateSettings.parse(ratesBody(ratesForm(s)))).toEqual(s);
  });
  it("words a refused save", () => {
    expect(settingsError({ status: 403, error: "Forbidden", unavailable: false }, "The pacing settings")).toBe("Changing these settings needs the Manage Settings permission.");
    expect(settingsError({ status: 404, error: "x", unavailable: true }, "The pacing settings")).toBe("The pacing settings are not available yet.");
    expect(settingsError({ status: 400, error: "burstSettleSec: Number must be less than or equal to 30", unavailable: false }, "x")).toBe("burstSettleSec: Number must be less than or equal to 30");
  });
});
