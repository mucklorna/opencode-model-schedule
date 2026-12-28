import { describe, expect, test } from "bun:test";
import { parseOverrideDates, parseSchedule } from "../src/parse.ts";

const base = `{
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
}`;

describe("parseSchedule", () => {
  test("parses the peak schedule", () => {
    const { schedule, diagnostics } = parseSchedule(base, "/tmp/model-schedule.jsonc");
    expect(diagnostics).toEqual([]);
    expect(schedule.rules).toHaveLength(2);
    expect(schedule.sourceFile).toBe("/tmp/model-schedule.jsonc");
    const peak = schedule.rules[0]!;
    expect(peak.when?.tz).toBe("UTC");
    expect(peak.when?.windows).toEqual([
      { start: 60, end: 240 },
      { start: 360, end: 600 },
    ]);
    expect(peak.when?.days).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
    expect(peak.when?.holidays).toEqual({ country: "CN", mode: "exclude" });
    expect(schedule.rules[1]!.when).toBeUndefined();
    expect(peak.sourceFile).toBe("/tmp/model-schedule.jsonc");
  });

  test("reports a UTC offset timezone with an IANA hint", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({ rules: [{ when: { tz: "UTC+5" }, model: { providerID: "A", modelID: "m" } }] }),
    );
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain("UTC+5");
    expect(diagnostics.join("\n")).toContain("IANA");
  });

  test("skips a rule with an invalid window", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [
          { when: { windows: ["nope"] }, model: { providerID: "A", modelID: "m" } },
          { model: { providerID: "A", modelID: "fallback" } },
        ],
      }),
    );
    expect(schedule.rules).toHaveLength(1);
    expect(schedule.rules[0]!.model.modelID).toBe("fallback");
    expect(diagnostics.join("\n")).toContain("invalid window");
  });

  test("rejects an empty window", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({ rules: [{ when: { windows: ["05:00-05:00"] }, model: { providerID: "A", modelID: "m" } }] }),
    );
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain("empty window");
  });

  test("accepts a window crossing midnight", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({ rules: [{ when: { windows: ["22:00-02:00"] }, model: { providerID: "A", modelID: "m" } }] }),
    );
    expect(diagnostics).toEqual([]);
    expect(schedule.rules[0]!.when?.windows).toEqual([{ start: 1320, end: 120 }]);
  });

  test("rejects model.variant with a clear diagnostic", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [{ when: {}, model: { providerID: "A", modelID: "m", variant: "low" } }],
      }),
    );
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain("variant");
  });

  test("treats an empty when object as always-match", () => {
    const { schedule } = parseSchedule(JSON.stringify({ rules: [{ when: {}, model: { providerID: "A", modelID: "m" } }] }));
    expect(schedule.rules[0]!.when).toBeUndefined();
  });

  test("warns on unknown keys and skips the offending rule or file", () => {
    const whenRule = parseSchedule(
      JSON.stringify({ rules: [{ when: { tz: "UTC", nope: 1 }, model: { providerID: "A", modelID: "m" } }] }),
    );
    expect(whenRule.diagnostics.join("\n")).toContain('unknown when key "nope"');
    expect(whenRule.schedule.rules).toHaveLength(0);

    const ruleKey = parseSchedule(
      JSON.stringify({ rules: [{ foo: 1, model: { providerID: "A", modelID: "m" } }, { model: { providerID: "A", modelID: "ok" } }] }),
    );
    expect(ruleKey.diagnostics.join("\n")).toContain('unknown rule key "foo"');
    expect(ruleKey.schedule.rules).toHaveLength(1);
    expect(ruleKey.schedule.rules[0]!.model.modelID).toBe("ok");

    const rootKey = parseSchedule(
      JSON.stringify({ rules: [{ model: { providerID: "A", modelID: "m" } }], extra: true }),
    );
    expect(rootKey.diagnostics.join("\n")).toContain('unknown schedule key "extra"');
    expect(rootKey.schedule.rules).toHaveLength(0);
  });

  test("warns on an invalid dateRange and skips the rule", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [{ when: { dateRange: { from: "2026-02-01", to: "2026-01-01" } }, model: { providerID: "A", modelID: "m" } }],
      }),
    );
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain("dateRange.from");
  });

  test("friendly parse errors point at the position and stay short", () => {
    const truncated = parseSchedule('{\n  "rules": [\n    { "model": { "providerID": "A", "modelID": "m" } }\n  ]\n');
    expect(truncated.schedule.rules).toHaveLength(0);
    expect(truncated.diagnostics.join("\n")).toMatch(/invalid JSON in the schedule file: invalid JSON at line \d+, column \d+: expected '}'/);
    const comma = parseSchedule('{\n  "rules": [\n    { "model": { "providerID": "A" "modelID": "m" } }\n  ]\n}');
    expect(comma.diagnostics.join("\n")).toContain("invalid JSON in the schedule file: invalid JSON at line");
    expect(comma.diagnostics.join("\n")).not.toContain("JSON Parse error");
    const trailing = parseSchedule('{ "rules": [] } oops');
    expect(trailing.diagnostics.join("\n")).toContain("invalid JSON in the schedule file: invalid JSON");
    expect(trailing.diagnostics.join("\n")).not.toContain("JSON Parse error");
  });

  test("reports a JSON parse error", () => {
    const { schedule, diagnostics } = parseSchedule("{ nope");
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain("invalid JSON in the schedule file");
  });

  test("reports a missing rules array", () => {
    const { schedule, diagnostics } = parseSchedule(JSON.stringify({ nope: [] }));
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain('"rules"');
  });

  test("keeps valid holiday override fields", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [
          {
            when: { holidays: { country: "cn", mode: "include", dates: ["2026-02-16"], file: "cn.jsonc" } },
            model: { providerID: "A", modelID: "m" },
          },
        ],
      }),
    );
    expect(diagnostics).toEqual([]);
    expect(schedule.rules[0]!.when?.holidays).toEqual({
      country: "CN",
      mode: "include",
      dates: ["2026-02-16"],
      file: "cn.jsonc",
    });
  });

  test("invalid dateRange values and malformed when/model are rejected", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [
          { when: { nope: 1 }, model: { providerID: "A", modelID: "m" } },
          { when: { windows: [{ start: 1 }] }, model: { providerID: "A", modelID: "m" } },
          { when: { windows: "no" }, model: { providerID: "A", modelID: "m" } },
          { when: { windows: [] }, model: { providerID: "A", modelID: "m" } },
          { when: { dateRange: { from: "2026-01-01", to: "bad" } }, model: { providerID: "A", modelID: "m" } },
          { when: { dateRange: { from: "2026-01-01", to: "2026-01-02", nope: 1 } }, model: { providerID: "A", modelID: "m" } },
          { when: { dateRange: { from: "2026-01-01", to: "2026-01-02" } }, model: { providerID: "A", modelID: "m", x: 1 } },
          { when: { dateRange: { from: "2026-01-01", to: "2026-01-02" } }, model: { providerID: "A/m", modelID: "m" } },
          { when: { dateRange: { from: "2026-01-01", to: "2026-01-02" } }, model: { providerID: "A", modelID: "" } },
          { when: { dateRange: { from: "2026-01-01", to: "2026-01-02" } }, model: null },
        ],
      }),
    );
    expect(schedule.rules).toHaveLength(0);
    const text = diagnostics.join("\n");
    expect(text).toContain("dateRange.to must be a valid");
    expect(text).toContain("unknown dateRange key");
    expect(text).toContain("unknown model key");
    expect(text).toContain("providerID must be a non-empty string");
    expect(text).toContain("modelID must be a non-empty string");
    expect(text).toContain("model must be an object");
  });

  test("malformed fields produce rule-level diagnostics and skip the rule", () => {
    const { schedule, diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [
          { when: { days: 3 }, model: { providerID: "A", modelID: "m" } },
          { when: { days: [] }, model: { providerID: "A", modelID: "m" } },
          { when: { days: ["Funday", 5] }, model: { providerID: "A", modelID: "m" } },
          { when: { holidays: 5 }, model: { providerID: "A", modelID: "m" } },
          { when: { holidays: { country: "C", mode: "exclude" } }, model: { providerID: "A", modelID: "m" } },
          { when: { holidays: { country: "CN", mode: "sometimes" } }, model: { providerID: "A", modelID: "m" } },
          { when: { holidays: { country: "CN", mode: "exclude", dates: "2026-01-01" } }, model: { providerID: "A", modelID: "m" } },
          { when: { holidays: { country: "CN", mode: "exclude", file: "" } }, model: { providerID: "A", modelID: "m" } },
          { when: { tz: 5 }, model: { providerID: "A", modelID: "m" } },
          { when: 5, model: { providerID: "A", modelID: "m" } },
        ],
      }),
    );
    expect(schedule.rules).toHaveLength(0);
    const text = diagnostics.join("\n");
    expect(text).toContain("days must be an array");
    expect(text).toContain("days must not be empty");
    expect(text).toContain("unknown day");
    expect(text).toContain("holidays must be an object");
    expect(text).toContain("holidays.country must be");
    expect(text).toContain("holidays.mode must be");
    expect(text).toContain("holidays.dates must be an array");
    expect(text).toContain("holidays.file must be a non-empty path");
    expect(text).toContain("invalid tz");
    expect(text).toContain("when must be an object");
  });

  test("non-object rules and malformed roots are reported", () => {
    const { schedule, diagnostics } = parseSchedule(JSON.stringify({ rules: [1, { when: { tz: "UTC" } }] }));
    expect(schedule.rules).toHaveLength(0);
    expect(diagnostics.join("\n")).toContain("rule 1: rule must be an object");
    expect(diagnostics.join("\n")).toContain("model must be an object");
    expect(parseSchedule("[]").diagnostics.join("\n")).toContain("must be a JSON object");
    expect(parseSchedule("42").diagnostics.join("\n")).toContain("must be a JSON object");
  });

  test("parseDay accepts exactly three-letter day names", () => {
    const ok = parseSchedule(
      JSON.stringify({ rules: [{ when: { tz: "UTC", days: ["mon"] }, model: { providerID: "A", modelID: "m" } }] }),
    );
    expect(ok.schedule.rules[0]!.when?.days).toEqual(["Mon"]);
    const bad = parseSchedule(
      JSON.stringify({ rules: [{ when: { tz: "UTC", days: ["mon", "SUNDAY"] }, model: { providerID: "A", modelID: "m" } }] }),
    );
    expect(bad.diagnostics.join("\n")).toContain('unknown day "SUNDAY"');
    expect(bad.schedule.rules).toHaveLength(0);
    expect(
      parseSchedule(
        JSON.stringify({ rules: [{ when: { tz: "UTC", days: ["Monkey"] }, model: { providerID: "A", modelID: "m" } }] }),
      ).schedule.rules,
    ).toHaveLength(0);
  });

  test("rejects invalid holiday dates and unknown holidays keys", () => {
    const { diagnostics } = parseSchedule(
      JSON.stringify({
        rules: [
          {
            when: { holidays: { country: "CN", mode: "exclude", dates: ["2026-13-40"], nope: true } },
            model: { providerID: "A", modelID: "m" },
          },
        ],
      }),
    );
    const text = diagnostics.join("\n");
    expect(text).toContain("invalid holiday date");
    expect(text).toContain('unknown holidays key "nope"');
  });
});

describe("parseOverrideDates", () => {
  test("parses a flat array", () => {
    const result = parseOverrideDates(`["2026-02-16", "2026-02-17", /* dup */ "2026-02-16"]`);
    expect(result.diagnostics).toEqual([]);
    expect(result.dates).toEqual(["2026-02-16", "2026-02-17"]);
  });

  test("parses an object keyed by year", () => {
    const result = parseOverrideDates(`{ "2027": ["2027-01-01"] }`);
    expect(result.diagnostics).toEqual([]);
    expect(result.dates).toEqual(["2027-01-01"]);
  });

  test("reports invalid entries but keeps valid dates", () => {
    const result = parseOverrideDates(`["bad", "2026-01-01"]`);
    expect(result.dates).toEqual(["2026-01-01"]);
    expect(result.diagnostics.join("\n")).toContain('invalid holiday date "bad"');
  });

  test("reports invalid JSON", () => {
    const result = parseOverrideDates("{ nope");
    expect(result.dates).toEqual([]);
    expect(result.diagnostics.join("\n")).toContain("invalid JSON in the holidays file");
  });

  test("rejects override dates that do not belong to their year key", () => {
    const result = parseOverrideDates(`{ "2027": ["2028-01-01", "2027-01-01"] }`);
    expect(result.dates).toEqual(["2027-01-01"]);
    expect(result.diagnostics.join("\n")).toContain('does not match year "2027"');
  });

  test("reports malformed override roots and entries", () => {
    expect(parseOverrideDates("5").diagnostics.join("\n")).toContain("must be an array or an object");
    expect(parseOverrideDates(`{ "2027": 5 }`).diagnostics.join("\n")).toContain("entries must be arrays");
    expect(parseOverrideDates(`{ "20xx": [] }`).diagnostics.join("\n")).toContain('unknown holidays file key "20xx"');
  });
});