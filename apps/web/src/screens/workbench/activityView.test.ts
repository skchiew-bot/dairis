import { describe, expect, it } from "vitest";
import { burstNote, elapsedLabel, pauseLine, secondsBetween } from "./activityView";

const T = Date.parse("2026-12-10T02:00:00.000Z");

describe("Workbench activity labels", () => {
  it("formats elapsed time as m:ss, and h:mm:ss from an hour", () => {
    expect(elapsedLabel(0)).toBe("0:00");
    expect(elapsedLabel(80)).toBe("1:20");
    expect(elapsedLabel(3920)).toBe("1:05:20");
    expect(elapsedLabel(-5)).toBe("0:00");
  });

  it("counts seconds from an API time, never below 0", () => {
    expect(secondsBetween("2026-12-10T01:58:40.000Z", T)).toBe(80);
    expect(secondsBetween("2026-12-10T02:00:10.000Z", T)).toBe(0);
    expect(secondsBetween("not a time", T)).toBe(0);
  });

  it("writes the inbox burst note", () => {
    expect(burstNote({ count: 4, firstAt: "2026-12-10T02:00:00.000Z", lastAt: "2026-12-10T02:00:20.400Z" })).toBe("4 messages in 20 s");
  });

  it("never writes a burst as 0 s: under half a second reads 1 s, as the composer's burst line says 1 second", () => {
    expect(burstNote({ count: 3, firstAt: "2026-12-10T02:00:00.000Z", lastAt: "2026-12-10T02:00:00.400Z" })).toBe("3 messages in 1 s");
  });

  it("names the customer waiting longest in the send pause line, and ticks with the clock", () => {
    const next = { chatId: "C-2", customerName: "Mei Ling", channel: "whatsapp" as const, waitingSince: "2026-12-10T01:58:40.000Z" };
    expect(pauseLine(next, 24, T)).toEqual({ name: "Mei Ling", waited: "1:20", text: " has waited 1:20. Send unlocks in 0:24, or as soon as the customer replies." });
    expect(pauseLine(next, 23, T + 1000).waited).toBe("1:21");
  });

  it("keeps the original pause line when nobody else is waiting", () => {
    expect(pauseLine(null, 9, T)).toEqual({ name: null, waited: null, text: "Focus on your other chats. Send unlocks in 0:09, or as soon as the customer replies." });
  });
});
