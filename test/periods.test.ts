import { describe, expect, it } from "vitest";
import { nextPeriodStart, periodStart } from "../src/periods.js";

const at = (iso: string) => Date.parse(iso) / 1000;

describe("Altana spend periods (UTC-fixed)", () => {
  it("day", () => {
    expect(periodStart(at("2026-11-28T13:45:10Z"), 2)).toBe(at("2026-11-28T00:00:00Z"));
    expect(nextPeriodStart(at("2026-11-28T13:45:10Z"), 2)).toBe(at("2026-11-29T00:00:00Z"));
  });
  it("week starts Monday", () => {
    // 2026-11-28 is a Saturday; its week began Monday 2026-11-23.
    expect(periodStart(at("2026-11-28T13:45:10Z"), 3)).toBe(at("2026-11-23T00:00:00Z"));
    expect(nextPeriodStart(at("2026-11-28T13:45:10Z"), 3)).toBe(at("2026-11-30T00:00:00Z"));
    expect(periodStart(at("2026-11-30T00:00:00Z"), 3)).toBe(at("2026-11-30T00:00:00Z"));
  });
  it("month and year roll over correctly", () => {
    expect(nextPeriodStart(at("2026-12-31T23:59:59Z"), 4)).toBe(at("2027-01-01T00:00:00Z"));
    expect(nextPeriodStart(at("2026-02-10T00:00:00Z"), 4)).toBe(at("2026-03-01T00:00:00Z"));
    expect(nextPeriodStart(at("2026-06-01T00:00:00Z"), 5)).toBe(at("2027-01-01T00:00:00Z"));
  });
  it("minute and hour", () => {
    expect(periodStart(at("2026-11-28T13:45:10Z"), 0)).toBe(at("2026-11-28T13:45:00Z"));
    expect(nextPeriodStart(at("2026-11-28T13:45:10Z"), 1)).toBe(at("2026-11-28T14:00:00Z"));
  });
  it("rejects unknown periods", () => {
    expect(() => periodStart(0, 9)).toThrow();
  });
});
