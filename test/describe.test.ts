import { describe, expect, test } from "bun:test";
import { describeSchedule, describeWhen } from "../src/describe.ts";
import type { Rule } from "../src/types.ts";

describe("describeWhen", () => {
  test("describes fallbacks and empty rules", () => {
    expect(describeWhen(undefined)).toBe("Always");
    expect(describeWhen({})).toBe("Always");
    expect(describeWhen({ tz: "UTC" })).toBe("Always");
    expect(describeWhen({ days: [] })).toBe("Always");
  });

  test("describes windows, days and time zones", () => {
    expect(describeWhen({ windows: [{ start: 60, end: 240 }] })).toBe("Daily 01:00–04:00");
    expect(describeWhen({ windows: [{ start: 60, end: 120 }, { start: 360, end: 420 }], tz: "UTC" })).toBe(
      "Daily 01:00–02:00, 06:00–07:00 (UTC)",
    );
    expect(describeWhen({ windows: [{ start: 1320, end: 120 }], tz: "Asia/Shanghai" })).toBe(
      "Daily 22:00–02:00 (next day) (Asia/Shanghai)",
    );
  });

  test("compacts day lists into ranges and handles every day", () => {
    expect(describeWhen({ days: ["Mon", "Tue", "Wed", "Thu", "Fri"] })).toBe("Mon–Fri");
    expect(describeWhen({ days: ["Sat", "Sun"] })).toBe("Sat–Sun");
    expect(describeWhen({ days: ["Mon", "Wed", "Fri"] })).toBe("Mon, Wed, Fri");
    expect(describeWhen({ days: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] })).toBe("Every day");
    expect(describeWhen({ days: ["Mon", "Mon", "Tue"] })).toBe("Mon–Tue");
  });

  test("combines days, windows and time zone", () => {
    expect(
      describeWhen({
        tz: "UTC",
        days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
        windows: [{ start: 60, end: 240 }],
        holidays: { country: "CN", mode: "exclude" },
      }),
    ).toBe("Mon–Fri 01:00–04:00 (UTC) · except CN holidays");
  });

  test("describes date ranges and holidays", () => {
    expect(describeWhen({ dateRange: { from: "2026-01-01", to: "2026-01-31" } })).toBe(
      "2026-01-01 → 2026-01-31",
    );
    expect(describeWhen({ dateRange: { from: "2026-01-01", to: "2026-01-31" }, tz: "UTC" })).toBe(
      "2026-01-01 → 2026-01-31 (UTC)",
    );
    expect(describeWhen({ holidays: { country: "CN", mode: "include" } })).toBe("Only on CN holidays");
    expect(describeWhen({ holidays: { country: "CN", mode: "exclude" } })).toBe("Except CN holidays");
    expect(
      describeWhen({
        days: ["Mon"],
        windows: [{ start: 0, end: 60 }],
        dateRange: { from: "2026-01-01", to: "2026-01-31" },
        holidays: { country: "DE", mode: "include" },
      }),
    ).toBe("Mon 00:00–01:00 · 2026-01-01 → 2026-01-31 · only on DE holidays");
  });
});

describe("describeSchedule", () => {
  test("keeps file order, model ids and the active rule flag", () => {
    const rules: Rule[] = [
      {
        index: 1,
        when: { tz: "UTC", windows: [{ start: 60, end: 240 }] },
        model: { providerID: "Acme", modelID: "acme-fast" },
      },
      { index: 2, model: { providerID: "Acme", modelID: "acme-budget" } },
    ];
    expect(describeSchedule(rules, 2)).toEqual([
      {
        index: 1,
        when: "Daily 01:00–04:00 (UTC)",
        providerID: "Acme",
        modelID: "acme-fast",
        active: false,
      },
      { index: 2, when: "Always", providerID: "Acme", modelID: "acme-budget", active: true },
    ]);
  });
});
