import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zonedWallToUtc, zonedParts, nextBoundary, pickModel, ruleIgnoringHolidays } from "../src/match.ts";
import { parseSchedule } from "../src/parse.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "model-schedule-extra-"));
}

describe("zonedWallToUtc", () => {
  test("round-trips a normal wall time", () => {
    const instant = zonedWallToUtc(2026, 1, 6, 9, 0, "Asia/Shanghai");
    expect(instant.toISOString()).toBe("2026-01-06T01:00:00.000Z");
    expect(zonedParts(instant, "Asia/Shanghai").minutesOfDay).toBe(9 * 60);
  });

  test("handles the spring-forward gap", () => {
    // America/New_York springs forward on 2026-03-08 at 02:00 -> 03:00
    const instant = zonedWallToUtc(2026, 3, 8, 2, 30, "America/New_York");
    expect(instant.toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(zonedParts(instant, "America/New_York").minutesOfDay).toBe(3 * 60 + 30);
  });

  test("handles the fall-back fold (picks the first occurrence)", () => {
    // America/New_York falls back on 2026-11-01 at 02:00 -> 01:00
    const instant = zonedWallToUtc(2026, 11, 1, 1, 30, "America/New_York");
    expect(instant.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(zonedParts(instant, "America/New_York").minutesOfDay).toBe(1 * 60 + 30);
  });

  test("times are correct across all zones we use", () => {
    expect(zonedWallToUtc(2026, 1, 1, 0, 0, "UTC").toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(zonedWallToUtc(2026, 1, 1, 0, 0, "Asia/Shanghai").toISOString()).toBe("2025-12-31T16:00:00.000Z");
  });
});

describe("ruleIgnoringHolidays", () => {
  test("true when the non-holiday conditions match", () => {
    const { schedule } = parseSchedule(
      JSON.stringify({
        rules: [
          {
            when: { tz: "UTC", windows: ["01:00-04:00"], holidays: { country: "CN", mode: "exclude" } },
            model: { providerID: "A", modelID: "m" },
          },
        ],
      }),
    );
    const rule = schedule.rules[0]!;
    expect(ruleIgnoringHolidays(new Date("2026-01-06T02:00:00Z"), rule)).toBe(true);
    expect(ruleIgnoringHolidays(new Date("2026-01-06T05:00:00Z"), rule)).toBe(false);
    expect(ruleIgnoringHolidays(new Date("2026-01-06T02:00:00Z"), { model: rule.model, index: 1 })).toBe(true);
  });
});

describe("nextBoundary with holidays", () => {
  test("a holiday day moves the boundary to the next matching window", () => {
    const { schedule } = parseSchedule(
      JSON.stringify({
        rules: [
          {
            when: { tz: "UTC", windows: ["01:00-04:00"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], holidays: { country: "CN", mode: "exclude" } },
            model: { providerID: "A", modelID: "peak" },
          },
          { model: { providerID: "A", modelID: "fallback" } },
        ],
      }),
    );
    const rules = schedule.rules;
    // Tuesday 2026-01-06 02:00 UTC, Tuesday is a holiday until 2026-01-07
    const holidays = {
      hasHoliday: (country: string, date: string) => country === "CN" && (date === "2026-01-06" || date === "2026-01-07"),
    };
    const boundary = nextBoundary(new Date("2026-01-06T02:00:00Z"), rules, holidays);
    // Window on Tuesday is skipped (holiday), Wednesday is skipped too -> Thursday 2026-01-08 01:00
    expect(boundary.toISOString()).toBe("2026-01-08T01:00:00.000Z");
    expect(pickModel(new Date("2026-01-08T01:00:00Z"), rules, holidays)?.model.modelID).toBe("peak");
  });
});