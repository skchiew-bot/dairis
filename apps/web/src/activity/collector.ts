import type { ActivitySurface, FocusSignal, FocusSignalKind, PostActivitySignals } from "@dairis/contracts";

/**
 * Focus signal collector (docs/agent-activity.md section 3). It reports raw facts only: which chat is on screen, whether the page is
 * visible and focused, that input happened, that the reply box went from empty to not empty and back, and a heartbeat.
 * It never decides what a focus session is (the API works that out) and never holds text, keys or positions.
 *
 * No DOM here: useActivityCollector wires browser events to these methods, so the batching can be tested with fake timers.
 */

/** A batch goes to the API this often while there is something to send. */
export const FLUSH_MS = 5_000;
/** A heartbeat while the page is visible. */
export const HEARTBEAT_MS = 20_000;
/** At most one input signal in this window. */
export const INPUT_GAP_MS = 5_000;
/** The contract's limit per POST. */
export const MAX_BATCH = 200;
/** Signals held while the tracking setting is not known yet, or while the API is unreachable. The oldest go first. */
export const MAX_QUEUE = 400;

/** ok: the API took the batch. retry: the batch may go again (network failure or a server error); otherwise it is dropped. */
export type SendResult = { ok: boolean; retry: boolean };
export type Transport = (body: PostActivitySignals, keepalive: boolean) => Promise<SendResult>;

export type CollectorOptions = {
  surface: ActivitySurface;
  tabId: string;
  send: Transport;
  /** The page's state when the collector starts. */
  visible: boolean;
  focused: boolean;
  now?: () => number;
};

export type Collector = {
  /** true: send. false: tracking is off, record and send nothing. null: not known yet, hold signals and send nothing. */
  setTracking: (on: boolean | null) => void;
  /** The chat on screen and whether its reply box is empty. Only emptiness is passed in, never the draft. */
  setChat: (chatId: string | null, draftEmpty: boolean) => void;
  setVisible: (visible: boolean) => void;
  setFocused: (focused: boolean) => void;
  /** A key, pointer or wheel event happened. Kept to one signal per INPUT_GAP_MS. */
  input: () => void;
  /** The page is going away or into the back-forward cache: app_hidden, then send at once with keepalive. */
  pageHide: () => void;
  flush: (keepalive?: boolean) => Promise<void>;
  /** Stops the timers. The chat is cleared and the last batch leaves with keepalive. */
  dispose: () => void;
  /** Signals not sent yet (tests and diagnostics). */
  pending: () => FocusSignal[];
};

export function createCollector(opts: CollectorOptions): Collector {
  const now = opts.now ?? Date.now;
  let tracking: boolean | null = null;
  let visible = opts.visible;
  let focused = opts.focused;
  let chatId: string | null = null;
  let composing = false;
  let lastInput = Number.NEGATIVE_INFINITY;
  let queue: FocusSignal[] = [];
  let inFlight = false;
  let disposed = false;

  const push = (kind: FocusSignalKind, chat: string | null = chatId) => {
    if (tracking === false || disposed) return;
    queue.push({ kind, chatId: chat, at: new Date(now()).toISOString() });
    if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
  };

  /** Where things stand now, so the API can start from a known state (at start, and when tracking is switched back on). */
  const snapshot = () => {
    push(visible ? "app_visible" : "app_hidden");
    push(focused ? "window_focus" : "window_blur");
    if (chatId) push("chat_selected");
    if (composing) push("compose_start");
  };

  const sendChunk = async (chunk: FocusSignal[], keepalive: boolean) => {
    let r: SendResult;
    try { r = await opts.send({ tabId: opts.tabId, surface: opts.surface, signals: chunk }, keepalive); }
    catch { r = { ok: false, retry: true }; }
    // A batch that failed on the way is put back in front, unless tracking was switched off meanwhile.
    if (!r.ok && r.retry && tracking !== false) {
      queue = [...chunk, ...queue];
      if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
    }
    return r;
  };

  const flush = async (keepalive = false) => {
    if (tracking !== true || queue.length === 0) return;
    if (keepalive) {
      // The page is going: everything leaves now, in order, without waiting for answers.
      const all = queue;
      queue = [];
      for (let i = 0; i < all.length; i += MAX_BATCH) void sendChunk(all.slice(i, i + MAX_BATCH), true);
      return;
    }
    if (inFlight) return;
    inFlight = true;
    try {
      while (queue.length > 0 && tracking === true) {
        const chunk = queue.slice(0, MAX_BATCH);
        queue = queue.slice(chunk.length);
        const r = await sendChunk(chunk, false);
        if (!r.ok) break;
      }
    } finally {
      inFlight = false;
    }
  };

  const flushTimer = setInterval(() => { void flush(); }, FLUSH_MS);
  const heartbeatTimer = setInterval(() => { if (visible) push("heartbeat"); }, HEARTBEAT_MS);
  snapshot();

  return {
    setTracking: (on) => {
      if (on === tracking) return;
      const was = tracking;
      tracking = on;
      if (on === false) { queue = []; return; }
      if (on === true && was === false) snapshot();
    },
    setChat: (next, draftEmpty) => {
      if (next !== chatId) {
        if (composing) { push("compose_end"); composing = false; }
        chatId = next;
        push(next ? "chat_selected" : "chat_cleared", next);
      }
      const nowComposing = !!chatId && !draftEmpty;
      if (nowComposing !== composing) {
        composing = nowComposing;
        push(nowComposing ? "compose_start" : "compose_end");
      }
    },
    setVisible: (next) => {
      if (next === visible) return;
      visible = next;
      push(next ? "app_visible" : "app_hidden");
      if (!next) void flush(true);
    },
    setFocused: (next) => {
      if (next === focused) return;
      focused = next;
      push(next ? "window_focus" : "window_blur");
    },
    input: () => {
      const t = now();
      if (t - lastInput < INPUT_GAP_MS) return;
      lastInput = t;
      push("input");
    },
    pageHide: () => {
      if (visible) { visible = false; push("app_hidden"); }
      void flush(true);
    },
    flush,
    dispose: () => {
      if (disposed) return;
      clearInterval(flushTimer);
      clearInterval(heartbeatTimer);
      if (composing) { push("compose_end"); composing = false; }
      if (chatId) { chatId = null; push("chat_cleared", null); }
      void flush(true);
      disposed = true;
    },
    pending: () => [...queue],
  };
}

/** One id per browser tab (per page load), so two tabs of one person stay apart. */
export function newTabId(random: () => number = Math.random): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return Array.from({ length: 24 }, () => Math.floor(random() * 16).toString(16)).join("");
}
