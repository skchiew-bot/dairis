/**
 * The demo policy's deterministic phrase rules for an agent's draft. The Mock provider's message check answers from them, and response
 * validation (docs/behavioral-intelligence.md 5.6) runs them as its rule column for every provider, so they live in one place.
 */

/** Unconfirmed-promise phrases the demo policy blocks. */
export const PROMISE = /\b(guarantee[ds]?|promise[ds]?|100\s?%)|won[’']?t pay anything|will not pay anything|\bsaya (jamin|janji)\b|\bdijamin\b|保证|承诺/i;
/** Unprofessional agent language the demo policy blocks: dismissive, blaming, insulting or slangy replies. */
export const UNPROFESSIONAL = /\b(your problem|not my problem|not my job|your fault|you should have known|stupid|idiots?|dumb|useless|shut up|whatever|figure it out|deal with it|so what|wtf|damn|crap|sucks|bro|dude|lol)\b|can[’']?t be bothered|none of my business/i;
/** The professional rewrite the Mock offers for an unprofessional draft. */
export const PROFESSIONAL_REWRITE = "I understand this is frustrating. Let me look into it and explain what we can do next.";

/** "I can't promise that" declines a promise: response validation does not count it as one. */
const DECLINED_PROMISE = /\b(?:can[’']?t|cannot|can not|won[’']?t|will not|unable to|not able to|don[’']?t|do not|never)\s+(?:\w+\s+)?(?:promise|guarantee)[ds]?\b/gi;

/** The words of a draft that promise an outcome, with declined promises removed. Null when there is none. */
export function promiseIn(text: string): string | null {
  const m = PROMISE.exec(text.replace(DECLINED_PROMISE, " "));
  return m ? m[0] : null;
}

/** The unprofessional words of a draft, or null. */
export function unprofessionalIn(text: string): string | null {
  return UNPROFESSIONAL.exec(text)?.[0] ?? null;
}
