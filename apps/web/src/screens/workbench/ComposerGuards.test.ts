import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ResponseValidation, VALIDATION_DEFAULTS, type ValidationCriterion } from "@dairis/contracts";
import { ValidationPanel } from "./ComposerGuards";
import { validationView } from "./sendFlow";

const CRITERIA = Object.keys(VALIDATION_DEFAULTS.actions) as ValidationCriterion[];

/** A wrong figure: accuracy flagged as a Warning, everything else passes. */
const wrongPrice = ResponseValidation.parse({
  validationId: "AUD-1", verdict: "warn", rewrite: null, ruleVersion: 1, provider: "mock", model: null, promptVersion: null,
  criteria: CRITERIA.map((c) => ({
    criterion: c, label: c, outcome: c === "accuracy" ? "flag" : "pass", action: c === "accuracy" ? "warn" : VALIDATION_DEFAULTS.actions[c],
    reason: c === "accuracy" ? "A figure in this reply does not match the case facts: RM 40." : null, evidence: c === "accuracy" ? "RM 40" : null, source: "rule",
  })),
});

const panel = (sent: boolean) => renderToStaticMarkup(createElement(ValidationPanel, {
  view: validationView(wrongPrice), sent, busy: false, locked: false, blockShownAbove: false,
  onAcknowledge: () => {}, onUseRewrite: () => {}, onEdit: () => {}, onDismiss: () => {},
}));

describe("the validation panel for a warning", () => {
  it("asks for a decision on the draft: Edit Reply or Send Anyway", () => {
    const html = panel(false);
    expect(html).toContain("Airis Warns Before Sending");
    expect(html).toContain(">Send Anyway<");
    expect(html).toContain(">Edit Reply<");
  });
  it("once the reply went out with Send Anyway, keeps the warning rows but offers no second Send Anyway", () => {
    const html = panel(true);
    expect(html).not.toContain("Airis Warns Before Sending");
    expect(html).not.toContain(">Send Anyway<");
    expect(html).not.toContain(">Edit Reply<");
    expect(html).toContain("Sent · Guidance from Airis");
    expect(html).toContain('data-criterion="accuracy"');
    expect(html).toContain("Evidence: RM 40");
  });
});
