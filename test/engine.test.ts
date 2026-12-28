import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelScheduleEngine, buildHolidayPieces, type EngineDeps, type ModelValidator, type TimerApi } from "../src/engine.ts";
import { holidayCachePath } from "../src/holidays.ts";
import { parseSchedule } from "../src/parse.ts";
import type { ModelRef } from "../src/types.ts";

class FakeTimers implements TimerApi {
  timers: Array<{ fn: () => void; delay: number; cancelled: boolean; repeat: boolean }> = [];
  setTimer(fn: () => void, delayMs: number): () => void {
    const entry = { fn, delay: delayMs, cancelled: false, repeat: false };
    this.timers.push(entry);
    return () => {
      entry.cancelled = true;
    };
  }
  setInterval(fn: () => void, delayMs: number): () => void {
    const entry = { fn, delay: delayMs, cancelled: false, repeat: true };
    this.timers.push(entry);
    return () => {
      entry.cancelled = true;
    };
  }
  boundary(): { fn: () => void; delay: number } | undefined {
    const list = this.timers.filter((t) => !t.cancelled && !t.repeat);
    return list[list.length - 1];
  }
  heartbeat(): { fn: () => void; delay: number } | undefined {
    const list = this.timers.filter((t) => !t.cancelled && t.repeat);
    return list[list.length - 1];
  }
  fireBoundary(): void {
    const entry = this.boundary();
    if (!entry) throw new Error("no boundary timer");
    entry.fn();
  }
  activeBoundaryCount(): number {
    return this.timers.filter((t) => !t.cancelled && !t.repeat).length;
  }
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "model-schedule-eng-"));
}

function allowAll(): ModelValidator {
  return () => ({ ok: true });
}

async function waitFor(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met within timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface Harness {
  engine: ModelScheduleEngine;
  warnings: string[];
  reloads: () => number;
  timers: FakeTimers;
  dir: string;
  file: string;
  setSchedule: (text: string) => void;
  setNow: (date: Date) => void;
}

function makeHarness(options: {
  schedule?: string;
  now?: Date;
  validate?: () => Promise<ModelValidator>;
  localTz?: string;
  dir?: string;
  cacheDir?: string;
  intervalMinutes?: number;
  fetchImpl?: typeof fetch;
  onReload?: () => void;
} = {}): Harness {
  const dir = options.dir ?? tempDir();
  const file = join(dir, "model-schedule.jsonc");
  if (options.schedule !== undefined) writeFileSync(file, options.schedule);
  const timers = new FakeTimers();
  const warnings: string[] = [];
  let reloads = 0;
  let currentNow = options.now ?? new Date(Date.UTC(2026, 0, 6, 2, 0));
  const deps: EngineDeps = {
    scheduleFile: file,
    intervalMinutes: options.intervalMinutes ?? 15,
    validate: options.validate ?? (async () => allowAll()),
    onReload: () => {
      reloads++;
      options.onReload?.();
    },
    now: () => currentNow,
    localTz: options.localTz ?? "UTC",
    warn: (text) => warnings.push(text),
    cacheDir: options.cacheDir ?? join(dir, "cache"),
    timers,
    watch: () => ({ close: () => {} }),
    fetchImpl: options.fetchImpl ?? ((async () => new Response("[]", { status: 200 })) as unknown as typeof fetch),
  };
  const engine = new ModelScheduleEngine(deps);
  return {
    engine,
    warnings,
    reloads: () => reloads,
    timers,
    dir,
    file,
    setSchedule: (text: string) => writeFileSync(file, text),
    setNow: (date: Date) => {
      currentNow = date;
    },
  };
}

const peakSchedule = `{
  "rules": [
    {
      "when": { "tz": "UTC", "windows": ["01:00-04:00"], "days": ["Mon","Tue","Wed","Thu","Fri"] },
      "model": { "providerID": "Acme", "modelID": "peak" }
    },
    { "model": { "providerID": "Acme", "modelID": "fallback" } }
  ]
}`;

function cleanup(h: Harness): void {
  h.engine.dispose();
  rmSync(h.dir, { recursive: true, force: true });
}

describe("engine", () => {
  test("startup picks the peak model inside the window and skips reload when unchanged", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      // 2026-01-06 02:00 UTC is a Tuesday inside 01:00-04:00
      const result = await h.engine.refresh("startup");
      expect(result.changed).toBe(true);
      expect(h.engine.currentModel()).toEqual({ providerID: "Acme", modelID: "peak" });
      expect(h.timers.boundary()?.delay).toBe(2 * 60 * 60_000);
      // A second refresh with the same state does not report a change
      const again = await h.engine.refresh("heartbeat");
      expect(again.changed).toBe(false);
    } finally {
      cleanup(h);
    }
  });

  test("invalid_json_keeps_last_good_schedule", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      await h.engine.refresh("startup");
      expect(h.engine.currentModel()?.modelID).toBe("peak");
      h.setSchedule("{ broken");
      const result = await h.engine.refresh("file");
      expect(result.changed).toBe(false);
      expect(h.engine.currentModel()?.modelID).toBe("peak");
      expect(h.warnings.join("\n")).toContain("Invalid JSON at line");
      h.setSchedule(`{ "rules": [ { "model": { "providerID": "Acme", "modelID": "fallback" } } ] }`);
      const fixed = await h.engine.refresh("file");
      expect(fixed.changed).toBe(true);
      expect(h.engine.currentModel()?.modelID).toBe("fallback");
    } finally {
      cleanup(h);
    }
  });

  test("missing_initial_schedule_leaves_default_untouched", async () => {
    const h = makeHarness({});
    try {
      const result = await h.engine.refresh("startup");
      expect(result.changed).toBe(false);
      expect(h.engine.currentModel()).toBeUndefined();
      expect(h.warnings.join("\n")).toContain("Schedule file not found");
      expect(h.timers.boundary()).toBeDefined();
    } finally {
      cleanup(h);
    }
  });

  test("invalid_rule_variant_is_skipped_with_warning", async () => {
    const h = makeHarness({
      schedule: JSON.stringify({
        rules: [
          { when: { tz: "UTC" }, model: { providerID: "Acme", modelID: "peak", variant: "low" } },
          { model: { providerID: "Acme", modelID: "fallback" } },
        ],
      }),
    });
    try {
      await h.engine.refresh("startup");
      expect(h.engine.currentModel()?.modelID).toBe("fallback");
      expect(h.warnings.join("\n")).toContain("variant");
    } finally {
      cleanup(h);
    }
  });

  test("disabled_model_is_skipped_with_warning", async () => {
    const validator: ModelValidator = (ref: ModelRef) =>
      ref.modelID === "peak"
        ? { ok: false, diagnostic: 'model "peak" for provider "Acme" is disabled; rule skipped' }
        : { ok: true };
    const h = makeHarness({ schedule: peakSchedule, validate: async () => validator });
    try {
      await h.engine.refresh("startup");
      expect(h.engine.currentModel()?.modelID).toBe("fallback");
      expect(h.warnings.join("\n")).toContain("disabled");
    } finally {
      cleanup(h);
    }
  });

  test("schedule_change_reloads_only_when_selected_model_changes", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      await h.engine.refresh("startup");
      h.timers.fireBoundary();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.engine.currentModel()?.modelID).toBe("peak");
      // Still inside the window after the boundary? boundary at 04:00 would move to fallback.
      expect(h.reloads()).toBe(0);
      // Change the schedule so the same model stays selected: no reload
      h.setSchedule(
        JSON.stringify({
          rules: [
            { when: { tz: "UTC", windows: ["00:00-05:00"] }, model: { providerID: "Acme", modelID: "peak" } },
            { model: { providerID: "Acme", modelID: "fallback" } },
          ],
        }),
      );
      const same = await h.engine.refresh("file");
      expect(same.changed).toBe(false);
      // Change the schedule so the selected model differs: reports a change
      h.setSchedule(
        JSON.stringify({
          rules: [{ model: { providerID: "Acme", modelID: "other" } }],
        }),
      );
      const changed = await h.engine.refresh("file");
      expect(changed.changed).toBe(true);
      expect(h.engine.currentModel()?.modelID).toBe("other");
    } finally {
      cleanup(h);
    }
  });

  test("boundary timer reloads the registry when the selected model changes", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      await h.engine.refresh("startup");
      // Move the clock past the window end (04:00) and fire the boundary timer
      h.setNow(new Date(Date.UTC(2026, 0, 6, 4, 0)));
      h.timers.fireBoundary();
      await waitFor(() => h.reloads() === 1);
      expect(h.engine.currentModel()?.modelID).toBe("fallback");
      expect(h.reloads()).toBe(1);
    } finally {
      cleanup(h);
    }
  });

  test("peak_window_on_chinese_holiday_picks_fallback_via_cache", async () => {
    const cacheDir = tempDir();
    try {
      const schedule = `{
        "rules": [
          {
            "when": {
              "tz": "UTC",
              "windows": ["01:00-04:00"],
              "days": ["Mon","Tue","Wed","Thu","Fri"],
              "holidays": { "country": "CN", "mode": "exclude" }
            },
            "model": { "providerID": "Acme", "modelID": "peak" }
          },
          { "model": { "providerID": "Acme", "modelID": "fallback" } }
        ]
      }`;
      mkdirSync(join(cacheDir, "holidays"), { recursive: true });
      writeFileSync(
        holidayCachePath(cacheDir, "CN", 2026),
        JSON.stringify({ fetchedAt: "2026-01-05T23:00:00.000Z", dates: ["2026-01-06"] }),
      );
      writeFileSync(
        holidayCachePath(cacheDir, "CN", 2027),
        JSON.stringify({ fetchedAt: "2026-01-05T23:00:00.000Z", dates: [] }),
      );
      const h = makeHarness({ schedule, cacheDir });
      try {
        await h.engine.refresh("startup");
        expect(h.engine.currentModel()?.modelID).toBe("fallback");
      } finally {
        cleanup(h);
      }
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  test("missing holiday cache skips holiday rules and warns", async () => {
    const schedule = `{
      "rules": [
        { "when": { "tz": "UTC", "holidays": { "country": "CN", "mode": "exclude" } }, "model": { "providerID": "Acme", "modelID": "peak" } },
        { "model": { "providerID": "Acme", "modelID": "fallback" } }
      ]
    }`;
    const failingFetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const h = makeHarness({ schedule, fetchImpl: failingFetch });
    try {
      await h.engine.refresh("startup");
      expect(h.engine.currentModel()?.modelID).toBe("fallback");
      expect(h.warnings.join("\n")).toContain("holiday data for CN");
    } finally {
      cleanup(h);
    }
  });

  test("holiday data fetched in the background refreshes the model and triggers reload", async () => {
    const cacheDir = tempDir();
    try {
      const schedule = `{
        "rules": [
          { "when": { "tz": "UTC", "holidays": { "country": "XX", "mode": "include" } }, "model": { "providerID": "Acme", "modelID": "holiday" } },
          { "model": { "providerID": "Acme", "modelID": "fallback" } }
        ]
      }`;
      const payload = JSON.stringify([{ date: "2026-01-06", global: true }]);
      const fetchImpl = (async () => new Response(payload, { status: 200 })) as unknown as typeof fetch;
      const h = makeHarness({ schedule, cacheDir, fetchImpl });
      try {
        await h.engine.refresh("startup");
        // Initially there is no cache: holiday rule skipped -> fallback
        expect(h.engine.currentModel()?.modelID).toBe("fallback");
        // Wait for the background sync + follow-up refresh + reload
        const start = Date.now();
        while (h.engine.currentModel()?.modelID !== "holiday" && Date.now() - start < 2000) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(h.engine.currentModel()?.modelID).toBe("holiday");
        expect(h.reloads()).toBe(1);
        // The warning was emitted before the background fetch filled the cache
        expect(h.warnings.join("\n")).toContain("holiday data for XX");
      } finally {
        cleanup(h);
      }
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  test("inline dates and override file replace nager for those years", async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "cn.jsonc"), JSON.stringify({ "2027": ["2027-01-01"] }));
      const schedule = `{
        "rules": [
          { "when": { "tz": "UTC", "holidays": { "country": "CN", "mode": "include", "dates": ["2026-02-17"], "file": "cn.jsonc" } }, "model": { "providerID": "Acme", "modelID": "holiday" } },
          { "model": { "providerID": "Acme", "modelID": "fallback" } }
        ]
      }`;
      writeFileSync(join(dir, "model-schedule.jsonc"), schedule);
      let fetched: string[] = [];
      const fetchImpl = (async (url: string) => {
        fetched.push(String(url));
        return new Response("[]", { status: 200 });
      }) as unknown as typeof fetch;
      const h = makeHarness({ schedule, dir, fetchImpl });
      try {
        const feb = new Date(Date.UTC(2026, 1, 17, 2, 0));
        h.setNow(feb);
        await h.engine.refresh("startup");
        expect(h.engine.currentModel()?.modelID).toBe("holiday");
        const jan2027 = new Date(Date.UTC(2027, 0, 1, 2, 0));
        h.setNow(jan2027);
        const same = await h.engine.refresh("boundary");
        expect(same.changed).toBe(false);
        expect(h.engine.currentModel()?.modelID).toBe("holiday");
        const jan2027b = new Date(Date.UTC(2027, 0, 2, 2, 0));
        h.setNow(jan2027b);
        const result = await h.engine.refresh("boundary");
        expect(result.changed).toBe(true);
        expect(h.engine.currentModel()?.modelID).toBe("fallback");
        // Both 2026 and 2027 are covered by the overrides, so Nager is never requested for them
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fetched.some((url) => url.endsWith("/2026/CN") || url.endsWith("/2027/CN"))).toBe(false);
        expect(fetched.some((url) => url.endsWith("/2028/CN"))).toBe(true);
      } finally {
        cleanup(h);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing override file warns and falls back to nager", async () => {
    const dir = tempDir();
    try {
      const schedule = `{
        "rules": [
          { "when": { "tz": "UTC", "holidays": { "country": "CN", "mode": "exclude", "file": "missing.jsonc" } }, "model": { "providerID": "Acme", "modelID": "peak" } },
          { "model": { "providerID": "Acme", "modelID": "fallback" } }
        ]
      }`;
      const h = makeHarness({ schedule, dir });
      try {
        await h.engine.refresh("startup");
        expect(h.warnings.join("\n")).toContain("override file not found");
        // Without cache data the holiday condition is unknown -> fallback
        expect(h.engine.currentModel()?.modelID).toBe("fallback");
      } finally {
        cleanup(h);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("heartbeat and file watchers emit reload only on change", async () => {
    let onChange: () => void = () => {};
    const dir = tempDir();
    try {
      const file = join(dir, "model-schedule.jsonc");
      writeFileSync(file, peakSchedule);
      const timers = new FakeTimers();
      let reloads = 0;
      let warnings: string[] = [];
      const engine = new ModelScheduleEngine({
        scheduleFile: file,
        intervalMinutes: 15,
        validate: async () => allowAll(),
        onReload: () => {
          reloads++;
        },
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: (text) => warnings.push(text),
        cacheDir: join(dir, "cache"),
        timers,
        watch: (_path, cb) => {
          onChange = cb;
          return { close: () => {} };
        },
      });
      try {
        await engine.refresh("startup");
        engine.start();
        expect(timers.heartbeat()?.delay).toBe(15 * 60_000);
        // Firing heartbeat with unchanged schedule: no reload
        timers.heartbeat()?.fn();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(reloads).toBe(0);
        // Edit the file and fire the watcher callback: model changes -> reload
        writeFileSync(file, JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "fallback" } }] }));
        onChange();
        await waitFor(() => reloads === 1);
        expect(reloads).toBe(1);
        expect(engine.currentModel()?.modelID).toBe("fallback");
        // Dispose cancels timers and clears the selection
        engine.dispose();
        expect(engine.currentModel()).toBeUndefined();
        expect(timers.timers.find((t) => t.repeat)?.cancelled).toBe(true);
        expect(timers.activeBoundaryCount()).toBe(0);
      } finally {
        engine.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validate errors are reported and the boundary timer is re-armed", async () => {
    const dir = tempDir();
    try {
      const file = join(dir, "model-schedule.jsonc");
      writeFileSync(file, peakSchedule);
      const timers = new FakeTimers();
      const warnings: string[] = [];
      const engine = new ModelScheduleEngine({
        scheduleFile: file,
        intervalMinutes: 1,
        validate: async () => () => {
          throw new Error("registry gone");
        },
        onReload: () => {},
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: (text) => warnings.push(text),
        cacheDir: join(dir, "cache"),
        timers,
        watch: () => ({ close: () => {} }),
      });
      try {
        await expect(engine.refresh("startup")).rejects.toThrow("registry gone");
        expect(warnings.join("\n")).toContain("Couldn't refresh the schedule: Error: registry gone");
        expect(timers.boundary()).toBeDefined();
        expect(engine.status().error).toContain("Couldn't refresh the schedule");
      } finally {
        engine.dispose();
      }
      // dispose tolerates a throwing watcher closer
      const throwing = new ModelScheduleEngine({
        scheduleFile: file,
        intervalMinutes: 1,
        validate: async () => () => ({ ok: true }),
        onReload: () => {},
        warn: (text) => warnings.push(text),
        cacheDir: join(dir, "cache"),
        timers: new FakeTimers(),
        watch: () => ({
          close: () => {
            throw new Error("close boom");
          },
        }),
      });
      await throwing.refresh("startup");
      throwing.start();
      expect(() => throwing.dispose()).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing schedule after a good one keeps the last model and re-arms the boundary timer", async () => {
    const dir = tempDir();
    try {
      const file = join(dir, "model-schedule.jsonc");
      const timers = new FakeTimers();
      let now = new Date(Date.UTC(2026, 0, 6, 2, 0));
      const engine = new ModelScheduleEngine({
        scheduleFile: file,
        intervalMinutes: 15,
        validate: async () => allowAll(),
        onReload: () => {},
        now: () => now,
        localTz: "UTC",
        warn: () => {},
        cacheDir: join(dir, "cache"),
        timers,
        watch: () => ({ close: () => {} }),
      });
      writeFileSync(file, peakSchedule);
      try {
        await engine.refresh("startup");
        expect(engine.currentModel()?.modelID).toBe("peak");
        rmSync(file);
        now = new Date(Date.UTC(2026, 0, 6, 4, 0));
        timers.fireBoundary();
        await waitFor(() => engine.status().error?.includes("Schedule file not found") === true);
        expect(engine.currentModel()?.modelID).toBe("peak");
        expect(engine.status().error).toContain("Schedule file not found");
        expect(timers.boundary()).toBeDefined();
      } finally {
        engine.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("last good schedule stays active when every rule becomes invalid after a valid load", async () => {
    let modelsAvailable = true;
    const h = makeHarness({
      schedule: peakSchedule,
      validate: async () => (ref) =>
        modelsAvailable
          ? { ok: true }
          : { ok: false, diagnostic: `model "${ref.modelID}" is not available for provider "${ref.providerID}"` },
    });
    try {
      await h.engine.refresh("startup");
      expect(h.engine.currentModel()?.modelID).toBe("peak");
      modelsAvailable = false;
      const result = await h.engine.refresh("event");
      expect(result.changed).toBe(false);
      expect(h.engine.currentModel()?.modelID).toBe("peak");
      expect(h.engine.status().rules).toBe(2);
      expect(h.engine.status().totalRules).toBe(2);
      expect(h.engine.status().warnings.join("\n")).toContain("not available");
      expect(h.engine.status().error).toContain("No rule matches an available provider and model");
    } finally {
      cleanup(h);
    }
  });

  test("status nextBoundary is null when no future change exists", async () => {
    const h = makeHarness({ schedule: JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "only" } }] }) });
    try {
      await h.engine.refresh("startup");
      expect(h.engine.currentModel()?.modelID).toBe("only");
      expect(h.engine.status().nextBoundary).toBeNull();
      expect(h.timers.boundary()).toBeDefined();
    } finally {
      cleanup(h);
    }
  });

  test("status warnings clear after the schedule is fixed and return when the problem recurs", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      await h.engine.refresh("startup");
      const broken = JSON.stringify({
        rules: [{ when: { tz: "UTC" }, model: { providerID: "Acme", modelID: "peak", variant: "low" } }],
      });
      h.setSchedule(broken);
      await h.engine.refresh("file");
      // last valid schedule stays active and the broken file is reported
      expect(h.engine.currentModel()?.modelID).toBe("peak");
      expect(h.engine.status().warnings.join("\n")).toContain("variant");
      expect(h.engine.status().totalRules).toBe(2);
      expect(h.engine.status().error).toContain("Every rule in the schedule file is invalid");
      expect(h.engine.status().lastGoodKept).toBe(true);
      expect(h.engine.status().issues.map((issue) => issue.code)).toContain("no-valid-rules");

      h.setSchedule(peakSchedule);
      await h.engine.refresh("file");
      expect(h.engine.status().warnings).toEqual([]);
      expect(h.engine.status().error).toBeNull();
      expect(h.engine.status().totalRules).toBe(2);

      const before = h.warnings.join("\n").split("variant").length - 1;
      h.setSchedule(broken);
      await h.engine.refresh("file");
      const after = h.warnings.join("\n").split("variant").length - 1;
      expect(after).toBeGreaterThan(before);
    } finally {
      cleanup(h);
    }
  });

  test("an override file is watched and its edits trigger a refresh", async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, "cn.jsonc"), JSON.stringify(["2026-01-06"]));
      const schedule = JSON.stringify({
        rules: [
          {
            when: { tz: "UTC", holidays: { country: "CN", mode: "include", file: "cn.jsonc" } },
            model: { providerID: "Acme", modelID: "holiday" },
          },
          { model: { providerID: "Acme", modelID: "fallback" } },
        ],
      });
      writeFileSync(join(dir, "model-schedule.jsonc"), schedule);
      const watched = new Map<string, () => void>();
      const engine = new ModelScheduleEngine({
        scheduleFile: join(dir, "model-schedule.jsonc"),
        intervalMinutes: 15,
        validate: async () => allowAll(),
        onReload: () => {},
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: () => {},
        cacheDir: join(dir, "cache"),
        timers: new FakeTimers(),
        watch: (path, onChange) => {
          watched.set(path, onChange);
          return { close: () => {} };
        },
        fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
      });
      try {
        engine.start();
        await engine.refresh("startup");
        expect(engine.currentModel()?.modelID).toBe("holiday");
        expect(watched.has(join(dir, "cn.jsonc"))).toBe(true);
        writeFileSync(join(dir, "cn.jsonc"), JSON.stringify(["2026-01-07"]));
        watched.get(join(dir, "cn.jsonc"))?.();
        await waitFor(() => engine.currentModel()?.modelID === "fallback");
        expect(engine.currentModel()?.modelID).toBe("fallback");
      } finally {
        engine.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("boundary refresh with an unchanged model does not call reload", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      await h.engine.refresh("startup");
      h.setNow(new Date(Date.UTC(2026, 0, 6, 2, 3)));
      h.timers.fireBoundary();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.reloads()).toBe(0);
    } finally {
      cleanup(h);
    }
  });

  test("engine status reports current model, counts and next boundary", async () => {
    const h = makeHarness({ schedule: peakSchedule });
    try {
      await h.engine.refresh("startup");
      const status = h.engine.status();
      expect(status.current).toEqual({ providerID: "Acme", modelID: "peak", ruleIndex: 1 });
      expect(status.rules).toBe(2);
      expect(status.totalRules).toBe(2);
      expect(status.nextBoundary).toBe("2026-01-06T04:00:00.000Z");
      expect(status.error).toBeNull();
      expect(status.updatedAt).toBe("2026-01-06T02:00:00.000Z");
      expect(status.scheduleFile).toBe(h.file);
    } finally {
      cleanup(h);
    }
  });

  test("engine calls onStatus and setStatusListener on refresh, and clears the listener on dispose", async () => {
    const calls: Array<{ current: string | undefined }> = [];
    const dir = tempDir();
    try {
      const file = join(dir, "model-schedule.jsonc");
      writeFileSync(file, peakSchedule);
      const engine = new ModelScheduleEngine({
        scheduleFile: file,
        intervalMinutes: 15,
        validate: async () => allowAll(),
        onReload: () => {},
        onStatus: (status) => calls.push({ current: status.current?.modelID }),
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: () => {},
        cacheDir: join(dir, "cache"),
        timers: new FakeTimers(),
        watch: () => ({ close: () => {} }),
      });
      try {
        await engine.refresh("startup");
        expect(calls.at(-1)?.current).toBe("peak");
        const listenerCalls: string[] = [];
        engine.setStatusListener((status) => listenerCalls.push(status.current?.modelID ?? "none"));
        await engine.refresh("heartbeat");
        expect(listenerCalls.at(-1)).toBe("peak");
        engine.dispose();
        const before = listenerCalls.length;
        await engine.refresh("after-dispose");
        expect(listenerCalls.length).toBe(before);
      } finally {
        engine.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("engine records a blocking error when no rule is valid", async () => {
    const h = makeHarness({
      schedule: peakSchedule,
      validate: async () => () => ({ ok: false, diagnostic: "not available" }),
    });
    try {
      await h.engine.refresh("startup");
      const status = h.engine.status();
      expect(status.current).toBeNull();
      expect(status.rules).toBe(0);
      expect(status.totalRules).toBe(2);
      expect(status.error).toBe("No rule matches an available provider and model — the default model stays unchanged");
    } finally {
      cleanup(h);
    }
  });

  test("validate errors do not break the engine", async () => {
    const h = makeHarness({
      schedule: peakSchedule,
      validate: async () => {
        throw new Error("registry unavailable");
      },
    });
    try {
      await expect(h.engine.refresh("startup")).rejects.toThrow("registry unavailable");
    } finally {
      cleanup(h);
    }
  });

  test("a rule with an explicit tz and no holidays does not warn about missing holiday data", async () => {
    const h = makeHarness({
      schedule: JSON.stringify({ rules: [{ when: { tz: "UTC", windows: ["00:00-23:59"] }, model: { providerID: "Acme", modelID: "peak" } }] }),
      fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
    });
    try {
      await h.engine.refresh("startup");
      expect(h.warnings).toEqual([]);
      expect(h.engine.currentModel()?.modelID).toBe("peak");
    } finally {
      cleanup(h);
    }
  });
});

describe("buildHolidayPieces", () => {
  test("merges inline dates and override files", () => {
    const rules = parseSchedule(
      JSON.stringify({
        rules: [
          {
            when: { tz: "UTC", holidays: { country: "CN", mode: "exclude", dates: ["2026-01-01"], file: "cn.jsonc" } },
            model: { providerID: "A", modelID: "m" },
          },
        ],
      }),
      "/cfg/model-schedule.jsonc",
    ).schedule.rules;
    const overrides = buildHolidayPieces(rules, new Map([["/cfg/cn.jsonc", ["2027-01-01"]]]));
    const cn = overrides.get("CN");
    expect(cn).toBeDefined();
    expect([...(cn?.dates ?? [])].sort()).toEqual(["2026-01-01", "2027-01-01"]);
    expect([...(cn?.years ?? [])].sort()).toEqual(["2026", "2027"]);
  });

  test("skips a missing override file without throwing", () => {
    const rules = parseSchedule(
      JSON.stringify({
        rules: [{ when: { tz: "UTC", holidays: { country: "CN", mode: "exclude", file: "cn.jsonc" } }, model: { providerID: "A", modelID: "m" } }],
      }),
      "/cfg/model-schedule.jsonc",
    ).schedule.rules;
    const overrides = buildHolidayPieces(rules, new Map());
    expect(overrides.size).toBe(0);
  });
});