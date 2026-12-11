/** Static words on the WhatsApp Cost tab in a Live session. Headings, buttons, pills and table headers are Title Case; captions are sentence case. The figures and their notes come from the API. */
export const WA_LIVE_COPY = {
  measuredPill: "Measured From Live Chats",
  overviewHeading: "Overview by Month",
  overviewHead: ["Month", "Business Number", "Conversations", "Replies per Conversation", "Avoidable Reply Rate", "Service Messages", "Messages Avoided", "Free Used", "Charged", "Meta Cost", "LLM Calls", "Tokens (In · Out · Cached)", "LLM Cost per Conversation"],
  spendHeading: "Measured Spend",
  spendHead: ["Line", "Value", "Log Rows Behind It"],
  exportSpend: "Export Spend CSV",
  exportSpendShort: "Export Spend",
  viewRows: "View Rows",
  baselineHeading: "Baseline",
  noBaselinePill: "No Baseline for Live",
  reconHeading: "Reconciliation",
  reconHead: ["Month", "Number", "Charged (Counted)", "Meta Cost", "Status"],
  reconEmpty: "No Live service messages to count yet.",
  notCharged: "Not charged",
} as const;
