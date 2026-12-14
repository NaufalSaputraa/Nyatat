import { describe, expect, it } from "vitest";
import {
  computeNextOccurrenceDate,
  fromLocalDatetimeInputValue,
  shiftReminderIso,
  toLocalDatetimeInputValue,
} from "../dateUtils";

describe("dateUtils UTC <-> datetime-local conversion", () => {
  it("round-trips RFC3339 timestamps through local datetime-local without timezone drift", () => {
    const sourceWithOffset = "2026-12-08T09:00:00+07:00";
    const localInput = toLocalDatetimeInputValue(sourceWithOffset);
    expect(localInput).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

    const backToUtc = fromLocalDatetimeInputValue(localInput);
    expect(backToUtc).toBe("2026-12-08T02:00:00.000Z");
    expect(toLocalDatetimeInputValue(backToUtc)).toBe(localInput);
  });

  it("formats UTC timestamps in the host local timezone rather than stripping Z", () => {
    const utcIso = "2026-12-08T02:00:00Z";
    const d = new Date(utcIso);
    const pad = (n: number) => String(n).padStart(2, "0");
    const expectedLocal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

    expect(toLocalDatetimeInputValue(utcIso)).toBe(expectedLocal);
    expect(fromLocalDatetimeInputValue(expectedLocal)).toBe(
      "2026-12-08T02:00:00.000Z"
    );
  });

  it("rejects empty and invalid datetime strings safely", () => {
    expect(toLocalDatetimeInputValue(null)).toBe("");
    expect(toLocalDatetimeInputValue("")).toBe("");
    expect(toLocalDatetimeInputValue("not-a-date")).toBe("");

    expect(fromLocalDatetimeInputValue(null)).toBeNull();
    expect(fromLocalDatetimeInputValue("")).toBeNull();
    expect(fromLocalDatetimeInputValue("   ")).toBeNull();
    expect(fromLocalDatetimeInputValue("not-a-date")).toBeNull();
    expect(fromLocalDatetimeInputValue("2026-02-30T10:00")).toBeNull();
    expect(fromLocalDatetimeInputValue("2026-13-01T10:00")).toBeNull();
  });

  it("computes next occurrence dates for daily, weekdays, weekly, and monthly rules", () => {
    expect(computeNextOccurrenceDate("2026-12-09", "daily")).toBe("2026-12-10");
    expect(computeNextOccurrenceDate("2026-12-11", "weekdays")).toBe("2026-12-14");
    expect(computeNextOccurrenceDate("2026-12-09", "weekly")).toBe("2026-12-16");
    expect(computeNextOccurrenceDate("2026-01-31", "monthly")).toBe("2026-02-28");

    const shifted = shiftReminderIso("2026-12-09T02:00:00Z", "2026-12-16");
    expect(shifted).toBe("2026-12-16T02:00:00.000Z");
  });
});
