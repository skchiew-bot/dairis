import { useEffect, useRef, type RefObject } from "react";
import type { ActivitySurface } from "@dairis/contracts";
import { postActivitySignals } from "../api/client";
import { createCollector, newTabId, type Collector, type Transport } from "./collector";
import { getActivitySettingsSnapshot, refreshActivitySettings, subscribeActivitySettings, trackingFrom } from "./activitySettings";

/** One id for this tab, for as long as the page is loaded. */
const TAB_ID = newTabId();
/** The tracking setting is asked for again this often, and whenever the page becomes visible. */
const SETTINGS_REFRESH_MS = 60_000;

/** Network failures and server errors may be sent again; anything else (a 4xx) is dropped. */
const transport: Transport = async (body, keepalive) => {
  const r = await postActivitySignals(body, keepalive);
  return { ok: r.ok, retry: !r.ok && (r.status === 0 || r.status >= 500) };
};

const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
const hasFocus = () => typeof document === "undefined" || document.hasFocus();

/**
 * Mounts the focus signal collector for a screen. Pass the chat on screen and only whether its reply box is empty.
 * `root` limits input signals (key, pointer, wheel) to that element; without it, the whole page counts.
 * Nothing is sent while the administrator's tracking setting is off or not known yet.
 */
export function useActivityCollector({ surface, chatId, draftEmpty = true, root, enabled = true }: { surface: ActivitySurface; chatId: string | null; draftEmpty?: boolean; root?: RefObject<HTMLElement | null>; enabled?: boolean }) {
  const collector = useRef<Collector | null>(null);
  const chat = useRef({ chatId, draftEmpty });
  chat.current = { chatId, draftEmpty };

  useEffect(() => {
    if (!enabled) return;
    const c = createCollector({ surface, tabId: TAB_ID, send: transport, visible: isVisible(), focused: hasFocus() });
    collector.current = c;
    c.setChat(chat.current.chatId, chat.current.draftEmpty);

    const applySettings = () => c.setTracking(trackingFrom(getActivitySettingsSnapshot()));
    const unsubscribe = subscribeActivitySettings(applySettings);
    applySettings();
    void refreshActivitySettings();
    const settingsTimer = setInterval(() => { void refreshActivitySettings(); }, SETTINGS_REFRESH_MS);

    const onVisibility = () => {
      const v = isVisible();
      c.setVisible(v);
      if (v) void refreshActivitySettings();
    };
    const onPageHide = () => c.pageHide();
    const onPageShow = () => { c.setVisible(isVisible()); c.setFocused(hasFocus()); };
    const onFocus = () => c.setFocused(true);
    const onBlur = () => c.setFocused(false);
    const onInput = () => c.input();
    const target: HTMLElement | Document = root?.current ?? document;
    const inputOpts: AddEventListenerOptions = { capture: true, passive: true };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    for (const t of ["keydown", "pointerdown", "wheel"] as const) target.addEventListener(t, onInput, inputOpts);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      for (const t of ["keydown", "pointerdown", "wheel"] as const) target.removeEventListener(t, onInput, inputOpts);
      clearInterval(settingsTimer);
      unsubscribe();
      c.dispose();
      collector.current = null;
    };
  }, [surface, enabled, root]);

  useEffect(() => { collector.current?.setChat(chatId, draftEmpty); }, [chatId, draftEmpty]);
}
