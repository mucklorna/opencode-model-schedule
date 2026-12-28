import { describe, expect, test } from "bun:test";
import { nextBoundary, pickModel, zonedParts, type HolidayIndex } from "../src/match.ts";
import { parseSchedule } from "../src/parse.ts";
import type { Rule } from "../src/types.ts";

function rulesOf(text: string): Rule[] {
  const { schedule, diagnostics } = parseSchedule(text, "/tmp/model-schedule.jsonc");
  expect(diagnostics).toEqual([]);
  return [...schedule.rules];
}

const peakRules = (): Rule[] =>
  rulesOf(`{
    "rules": [
      {
        "when": {
          "tz": "UTC",
          "windows": ["01:00-04:00", "06:00-10:00"],
          "days": ["Mon","Tue","Wed","Thu","Fri"],
          "holidays": { "country": "CN", "mode": "exclude" }
        },
        "model": { "providerID": "Acme", "modelID": "peak" }
      },
      { "model": { "providerID": "Acme", "modelID": "fallback" } }
    ]
  }`);

const noHolidays: HolidayIndex = { hasHoliday: () => false };
const cnHoliday = (date: string): HolidayIndex => ({
  hasHoliday: (country, d) => (country === "CN" ? d === date : false),
});
const nhHoliday = (date: string): HolidayIndex => ({ hasHoliday: (_country, d) => d !== date });

const utc = (y: number, mo: number, d: number, h: number, mi = 0, sec = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi, sec));

describe("match", () => {
  test("peak_window_utc_weekday_picks_peak_model", () => {
    // 2026-01-06 is a Tuesday
    expect(pickModel(utc(2026, 1, 6, 2, 30), peakRules(), noHolidays)?.model.modelID).toBe("peak");
  });

  test("offpeak_evening_picks_fallback_rule", () => {
    expect(pickModel(utc(2026, 1, 6, 20, 0), peakRules(), noHolidays)?.model.modelID).toBe("fallback");
  });

  test("peak_window_on_chinese_holiday_picks_fallback", () => {
    const rules = peakRules();
    // 2026-01-06 Tuesday inside the 01:00-04:00 UTC window, but a holiday
    const result = pickModel(utc(2026, 1, 6, 2, 30), rules, cnHoliday("2026-01-06"));
    expect(result?.model.modelID).toBe("fallback");
    expect(result?.ruleIndex).toBe(2);
  });

  test("weekend_picks_fallback_even_in_window", () => {
    // 2026-01-10 is a Saturday
    expect(pickModel(utc(2026, 1, 10, 2, 30), peakRules(), noHolidays)?.model.modelID).toBe("fallback");
  });

  test("window_crossing_midnight_matches_both_sides", () => {
    const rules = rulesOf(
      JSON.stringify({ rules: [{ when: { tz: "UTC", windows: ["22:00-02:00"] }, model: { providerID: "A", modelID: "night" } }] }),
    );
    expect(pickModel(utc(2026, 1, 6, 23, 0), rules)?.model.modelID).toBe("night");
    expect(pickModel(utc(2026, 1, 7, 1, 0), rules)?.model.modelID).toBe("night");
    expect(pickModel(utc(2026, 1, 7, 2, 0), rules)).toBeUndefined();
    expect(pickModel(utc(2026, 1, 7, 12, 0), rules)).toBeUndefined();
  });

  test("first_matching_rule_wins", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "UTC", windows: ["01:00-04:00"] }, model: { providerID: "A", modelID: "first" } },
          { model: { providerID: "A", modelID: "second" } },
        ],
      }),
    );
    expect(pickModel(utc(2026, 1, 6, 2, 0), rules)?.model.modelID).toBe("first");
    expect(pickModel(utc(2026, 1, 6, 5, 0), rules)?.model.modelID).toBe("second");
  });

  test("rule_out_of_date_range_is_ignored", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "UTC", dateRange: { from: "2026-01-01", to: "2026-01-31" } }, model: { providerID: "A", modelID: "jan" } },
          { model: { providerID: "A", modelID: "always" } },
        ],
      }),
    );
    expect(pickModel(utc(2026, 1, 15, 0, 0), rules)?.model.modelID).toBe("jan");
    expect(pickModel(utc(2026, 2, 1, 0, 0), rules)?.model.modelID).toBe("always");
  });

  test("date_range_bounds_are_inclusive", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "UTC", dateRange: { from: "2026-01-01", to: "2026-01-31" } }, model: { providerID: "A", modelID: "jan" } },
          { model: { providerID: "A", modelID: "always" } },
        ],
      }),
    );
    expect(pickModel(utc(2026, 1, 1, 0, 0), rules)?.model.modelID).toBe("jan");
    expect(pickModel(utc(2026, 1, 31, 23, 59), rules)?.model.modelID).toBe("jan");
  });

  test("missing_holiday_data_falls_back_safely", () => {
    const rules = peakRules();
    const unknown: HolidayIndex = { hasHoliday: () => undefined };
    expect(pickModel(utc(2026, 1, 6, 2, 30), rules, unknown)?.model.modelID).toBe("fallback");
  });

  test("timezone_shift_moves_window", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "Asia/Shanghai", windows: ["06:00-10:00"] }, model: { providerID: "A", modelID: "morning" } },
          { model: { providerID: "A", modelID: "always" } },
        ],
      }),
    );
    // 22:00 UTC on Jan 5 = 06:00 Asia/Shanghai on Jan 6
    expect(pickModel(utc(2026, 1, 5, 22, 0), rules)?.model.modelID).toBe("morning");
    expect(pickModel(utc(2026, 1, 5, 21, 59), rules)?.model.modelID).toBe("always");
  });

  test("window_end_is_exclusive", () => {
    const rules = peakRules();
    expect(pickModel(utc(2026, 1, 6, 4, 0), rules, noHolidays)?.model.modelID).toBe("fallback");
    expect(pickModel(utc(2026, 1, 6, 3, 59), rules, noHolidays)?.model.modelID).toBe("peak");
  });

  test("days_use_local_date_of_current_moment", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [{ when: { tz: "UTC", windows: ["22:00-02:00"], days: ["Fri"] }, model: { providerID: "A", modelID: "night" } }],
      }),
    );
    // 2026-01-09 is a Friday: matches Friday evening and Friday 00:00-02:00, not Saturday 00:00-02:00
    expect(pickModel(utc(2026, 1, 9, 23, 0), rules)?.model.modelID).toBe("night");
    expect(pickModel(utc(2026, 1, 9, 1, 0), rules)?.model.modelID).toBe("night");
    expect(pickModel(utc(2026, 1, 10, 1, 0), rules)).toBeUndefined();
  });

  test("holidays_include_mode_requires_a_holiday", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "UTC", holidays: { country: "CN", mode: "include" } }, model: { providerID: "A", modelID: "holiday" } },
          { model: { providerID: "A", modelID: "always" } },
        ],
      }),
    );
    expect(pickModel(utc(2026, 1, 6, 2, 0), rules, cnHoliday("2026-01-06"))?.model.modelID).toBe("holiday");
    expect(pickModel(utc(2026, 1, 6, 2, 0), rules, nhHoliday("2026-01-06"))?.model.modelID).toBe("always");
  });

  test("holidays_exclude_mode_rejects_a_holiday", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "UTC", holidays: { country: "CN", mode: "exclude" } }, model: { providerID: "A", modelID: "work" } },
          { model: { providerID: "A", modelID: "always" } },
        ],
      }),
    );
    expect(pickModel(utc(2026, 1, 6, 2, 0), rules, cnHoliday("2026-01-06"))?.model.modelID).toBe("always");
    expect(pickModel(utc(2026, 1, 6, 2, 0), rules, nhHoliday("2026-01-06"))?.model.modelID).toBe("work");
  });

  test("zonedParts understands the date line", () => {
    const parts = zonedParts(utc(2026, 1, 1, 0, 30), "Pacific/Auckland");
    expect(parts.date).toBe("2026-01-01");
    expect(parts.weekday).toBe("Thu");
    expect(parts.minutesOfDay).toBe(13 * 60 + 30);
  });

  test("zonedParts uses the local zone when tz is omitted", () => {
    const parts = zonedParts(new Date());
    expect(parts.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]).toContain(parts.weekday);
  });

  test("a rule with no when always matches", () => {
    const rules = rulesOf(JSON.stringify({ rules: [{ model: { providerID: "A", modelID: "only" } }] }));
    expect(pickModel(utc(2026, 1, 6, 2, 0), rules)?.model.modelID).toBe("only");
  });
});

describe("nextBoundary", () => {
  test("next_boundary_picks_nearest_of_window_date_and_midnight", () => {
    const rules = peakRules();
    const boundary = nextBoundary(utc(2026, 1, 6, 0, 30), rules, noHolidays);
    expect(boundary.toISOString()).toBe("2026-01-06T01:00:00.000Z");
  });

  test("next_boundary_is_strictly_after_now", () => {
    const rules = peakRules();
    const now = utc(2026, 1, 6, 1, 0);
    expect(nextBoundary(now, rules, noHolidays).getTime()).toBeGreaterThan(now.getTime());
    expect(nextBoundary(utc(2026, 1, 6, 1, 0, 30), rules, noHolidays).toISOString()).toBe("2026-01-06T04:00:00.000Z");
  });

  test("next_boundary_before_window_end_inside_window", () => {
    const rules = peakRules();
    const boundary = nextBoundary(utc(2026, 1, 6, 2, 30), rules, noHolidays);
    expect(boundary.toISOString()).toBe("2026-01-06T04:00:00.000Z");
  });

  test("next_boundary_steps_across_a_weekend", () => {
    const rules = peakRules();
    // Friday 2026-01-09 10:30 UTC -> next peak is Monday 01:00
    const boundary = nextBoundary(utc(2026, 1, 9, 10, 30), rules, noHolidays);
    expect(boundary.toISOString()).toBe("2026-01-12T01:00:00.000Z");
  });

  test("next_boundary_moves_with_holiday_index", () => {
    const rules = peakRules();
    // Monday 2026-01-12 is a holiday: the whole day is skipped and the next window is Tuesday 01:00
    const boundary = nextBoundary(utc(2026, 1, 12, 0, 30), rules, cnHoliday("2026-01-12"));
    expect(boundary.toISOString()).toBe("2026-01-13T01:00:00.000Z");
  });

  test("next_boundary_moves_past_the_end_of_a_holiday", () => {
    const rules = peakRules();
    // Monday 2026-01-12 10:30 UTC (after the morning window) on a holiday: next change is Tuesday 01:00
    const boundary = nextBoundary(utc(2026, 1, 12, 10, 30), rules, cnHoliday("2026-01-12"));
    // 10:30-10:59 is still inside the 06:00-10:00? no: after the window, so the model is already fallback
    expect(boundary.toISOString()).toBe("2026-01-13T01:00:00.000Z");
  });

  test("next_boundary_returns_undefined_when_the_horizon_has_no_change", () => {
    const rules = peakRules();
    const boundary = nextBoundary(utc(2026, 1, 6, 1, 40), rules, noHolidays, 10);
    expect(boundary).toBeUndefined();
  });

  test("next_boundary_with_no_rules_is_undefined", () => {
    const now = utc(2026, 1, 6, 1, 0, 30);
    expect(nextBoundary(now, [])).toBeUndefined();
  });

  test("next_boundary_respects_dst_transition", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "America/New_York", windows: ["09:00-17:00"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"] }, model: { providerID: "A", modelID: "work" } },
          { model: { providerID: "A", modelID: "off" } },
        ],
      }),
    );
    // 2026-03-09 Monday 02:00 UTC = Sunday 22:00 EDT -> next boundary Monday 09:00 EDT = 13:00 UTC
    const boundary = nextBoundary(utc(2026, 3, 9, 2, 0), rules, noHolidays);
    expect(boundary.toISOString()).toBe("2026-03-09T13:00:00.000Z");
  });

  test("DST spring-forward: a window inside the skipped hour never matches", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "America/New_York", windows: ["02:00-03:00"] }, model: { providerID: "A", modelID: "night" } },
          { model: { providerID: "A", modelID: "off" } },
        ],
      }),
    );
    // 2026-03-08 02:00 EST jumps to 03:00 EDT (06:59 UTC = 01:59 EST, 07:00 UTC = 03:00 EDT)
    expect(pickModel(new Date("2026-03-08T06:59:00Z"), rules)?.model.modelID).toBe("off");
    expect(pickModel(new Date("2026-03-08T07:00:00Z"), rules)?.model.modelID).toBe("off");
    expect(pickModel(new Date("2026-03-08T07:30:00Z"), rules)?.model.modelID).toBe("off");
  });

  test("DST spring-forward: boundary jumps from 01:00 EST to 03:00 EDT", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "America/New_York", windows: ["03:00-04:00"] }, model: { providerID: "A", modelID: "work" } },
          { model: { providerID: "A", modelID: "off" } },
        ],
      }),
    );
    expect(pickModel(new Date("2026-03-08T06:59:00Z"), rules)?.model.modelID).toBe("off");
    expect(pickModel(new Date("2026-03-08T07:00:00Z"), rules)?.model.modelID).toBe("work");
    expect(nextBoundary(new Date("2026-03-08T06:00:00Z"), rules).toISOString()).toBe("2026-03-08T07:00:00.000Z");
  });

  test("DST fall-back: a repeated local hour matches both occurrences until 02:00 EST", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "America/New_York", windows: ["01:00-02:00"] }, model: { providerID: "A", modelID: "night" } },
          { model: { providerID: "A", modelID: "off" } },
        ],
      }),
    );
    // 2026-11-01: 01:xx happens in EDT (05:xx UTC) and again in EST (06:xx UTC); 02:00 EST is 07:00 UTC
    expect(pickModel(new Date("2026-11-01T04:59:00Z"), rules)?.model.modelID).toBe("off");
    expect(pickModel(new Date("2026-11-01T05:30:00Z"), rules)?.model.modelID).toBe("night");
    expect(pickModel(new Date("2026-11-01T06:30:00Z"), rules)?.model.modelID).toBe("night");
    expect(pickModel(new Date("2026-11-01T07:00:00Z"), rules)?.model.modelID).toBe("off");
    expect(nextBoundary(new Date("2026-11-01T05:30:00Z"), rules).toISOString()).toBe("2026-11-01T07:00:00.000Z");
  });

  test("next_boundary_inside_the_fall_back_fold", () => {
    const rules = rulesOf(
      JSON.stringify({
        rules: [
          { when: { tz: "America/New_York", windows: ["01:00-02:00"] }, model: { providerID: "A", modelID: "night" } },
          { model: { providerID: "A", modelID: "off" } },
        ],
      }),
    );
    // 2026-11-01 the 01:00-02:00 local window spans both 01:xx occurrences; it ends at 02:00 EST = 07:00 UTC
    const now = new Date("2026-11-01T05:30:00.000Z"); // 01:30 EDT (first occurrence)
    expect(pickModel(now, rules)?.model.modelID).toBe("night");
    const boundary = nextBoundary(now, rules, noHolidays);
    expect(boundary.toISOString()).toBe("2026-11-01T07:00:00.000Z");
  });
});