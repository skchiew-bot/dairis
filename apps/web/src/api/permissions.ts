import type { StoredSession } from "./session";

/**
 * What the signed-in person may change, from the permissions the API gave at sign-in. Display only: the API checks every change itself
 * (settings.manage on every settings change, 403 otherwise), so a stale session can never change anything.
 */
export const canManageSettings = (s: StoredSession | null | undefined) => !!s?.permissions?.includes("settings.manage");

/** Shown on the Settings screen and the Settings menu when the session cannot change settings. */
export const SETTINGS_READ_ONLY = "Only a Team Lead can change settings. Switch to Rina K. to edit.";
