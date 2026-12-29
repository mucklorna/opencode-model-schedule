import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addOverride,
  buildHolidayIndex,
  collectHolidayNeeds,
  fetchHolidayCn,
  fetchHolidays,
  fetchNagerHolidays,
  fileCacheReader,
  holidayCachePath,
  loadOverrideFile,
  resolveCacheDir,
  resolveOverridePath,
  syncHolidays,
} from "../src/holidays.ts";
import { pickModel } from "../src/match.ts";
import { parseSchedule } from "../src/parse.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "model-schedule-hol-"));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const nagerPayload = [
  { date: "2026-01-01", global: true },
  { date: "2026-02-17", global: true },
  { date: "2026-06-19", global: false },
];

describe("holidays", () => {
  test("resolveCacheDir honors XDG_CACHE_HOME and falls back to ~/.cache", () => {
    expect(resolveCacheDir({ XDG_CACHE_HOME: "/xdg" }, "/home/u")).toBe(join("/xdg", "opencode"));
    expect(resolveCacheDir({}, "/home/u")).toBe(join("/home/u", ".cache", "opencode"));
    expect(resolveCacheDir({ XDG_CACHE_HOME: "" }, "/home/u")).toBe(join("/home/u", ".cache", "opencode"));
  });

  test("resolveOverridePath keeps absolute paths and resolves relative ones", () => {
    expect(resolveOverridePath("/cfg/model-schedule.jsonc", "cn.jsonc")).toBe("/cfg/cn.jsonc");
    expect(resolveOverridePath("C:\\cfg\\model-schedule.jsonc", "cn.jsonc")).toBe("C:\\cfg\\cn.jsonc");
    expect(resolveOverridePath("/cfg/model-schedule.jsonc", "/abs/cn.jsonc")).toBe("/abs/cn.jsonc");
    expect(resolveOverridePath(undefined, "cn.jsonc")).toBe("cn.jsonc");
  });

  test("buildHolidayIndex uses Nager cache when there is no override", () => {
    const dir = tempDir();
    try {
      const path = holidayCachePath(dir, "CN", 2026);
      mkdirSync(join(dir, "holidays"), { recursive: true });
      writeFileSync(path, JSON.stringify({ fetchedAt: "2026-01-01T00:00:00.000Z", dates: ["2026-01-01", "2026-02-17"] }));
      const index = buildHolidayIndex(new Map(), fileCacheReader(dir, (p) => readFileSync(p, "utf8")));
      expect(index.hasHoliday("CN", "2026-01-01")).toBe(true);
      expect(index.hasHoliday("CN", "2026-02-17")).toBe(true);
      expect(index.hasHoliday("CN", "2026-05-01")).toBe(false);
      expect(index.hasHoliday("US", "2026-01-01")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("inline_dates_override_nager_for_that_country_and_year", () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, "holidays"), { recursive: true });
      writeFileSync(
        holidayCachePath(dir, "CN", 2026),
        JSON.stringify({ fetchedAt: "2026-01-01T00:00:00.000Z", dates: ["2026-01-01"] }),
      );
      const overrides = new Map<string, { dates: Set<string>; years: Set<string> }>();
      addOverride(overrides, "CN", ["2026-02-16", "2027-01-01"]);
      const index = buildHolidayIndex(overrides, fileCacheReader(dir, (p) => readFileSync(p, "utf8")));
      // The overridden year (2026) ignores Nager entirely
      expect(index.hasHoliday("CN", "2026-01-01")).toBe(false);
      expect(index.hasHoliday("CN", "2026-02-16")).toBe(true);
      // A year NOT in the override falls through to Nager (and is unknown without a cache file)
      expect(index.hasHoliday("CN", "2028-01-01")).toBeUndefined();
      // 2027 is in the override, so it does not read the cache
      expect(index.hasHoliday("CN", "2027-01-01")).toBe(true);
      expect(index.hasHoliday("CN", "2027-05-01")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("collectHolidayNeeds skips overridden years", () => {
    const rules = parseSchedule(
      JSON.stringify({
        rules: [
          { when: { tz: "UTC", holidays: { country: "CN", mode: "exclude" } }, model: { providerID: "A", modelID: "m" } },
        ],
      }),
    ).schedule.rules;
    const needs = collectHolidayNeeds(rules, new Date("2026-06-01T00:00:00Z"), "UTC");
    expect([...(needs.get("CN") ?? [])].sort()).toEqual(["2026", "2027"]);
    const skip = new Map([["CN", new Set(["2026"])]]);
    const filtered = collectHolidayNeeds(rules, new Date("2026-06-01T00:00:00Z"), "UTC", skip);
    expect([...(filtered.get("CN") ?? [])]).toEqual(["2027"]);
    const all = new Map([["CN", new Set(["2026", "2027"])]]);
    expect(collectHolidayNeeds(rules, new Date("2026-06-01T00:00:00Z"), "UTC", all).size).toBe(0);
  });

  test("loadOverrideFile reads arrays and objects, reports missing files", async () => {
    const dir = tempDir();
    try {
      const empty = await loadOverrideFile(join(dir, "missing.jsonc"));
      expect(empty.dates).toBeUndefined();
      expect(empty.diagnostics.join("\n")).toContain("not found");
      writeFileSync(join(dir, "cn.jsonc"), `{ "2027": ["2027-01-01"], "2027-01-02": [] }`);
      const loaded = await loadOverrideFile(join(dir, "cn.jsonc"));
      expect(loaded.dates).toEqual(["2027-01-01"]);
      expect(loaded.diagnostics.join("\n")).toContain('unknown holidays file key "2027-01-02"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncHolidays writes a cache entry and keeps only global dates", async () => {
    const dir = tempDir();
    try {
      let called = 0;
      const fetchImpl = (async () => {
        called++;
        return jsonResponse(nagerPayload);
      }) as unknown as typeof fetch;
      const needs = new Map([["CN", new Set(["2026"])]]);
      const result = await syncHolidays({ cacheDir: dir, needs, now: new Date("2026-06-01T00:00:00Z"), fetchImpl });
      expect(result.changed).toBe(true);
      expect(called).toBe(1);
      const stored = JSON.parse(readFileSync(holidayCachePath(dir, "CN", 2026), "utf8")) as { dates: string[] };
      expect(stored.dates).toEqual(["2026-01-01", "2026-02-17"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale_holiday_cache_is_used_when_network_fails", async () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, "holidays"), { recursive: true });
      const stale = { fetchedAt: "2026-01-01T00:00:00.000Z", dates: ["2026-01-01"] };
      writeFileSync(holidayCachePath(dir, "CN", 2026), JSON.stringify(stale));
      const fetchImpl = (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch;
      const needs = new Map([["CN", new Set(["2026"])]]);
      const result = await syncHolidays({ cacheDir: dir, needs, now: new Date("2026-06-01T00:00:00Z"), fetchImpl });
      expect(result.changed).toBe(false);
      const index = buildHolidayIndex(new Map(), fileCacheReader(dir, (p) => readFileSync(p, "utf8")));
      expect(index.hasHoliday("CN", "2026-01-01")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fresh cache is not refetched; failures back off", async () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, "holidays"), { recursive: true });
      const fresh = { fetchedAt: "2026-05-31T23:00:00.000Z", dates: ["2026-01-01"] };
      writeFileSync(holidayCachePath(dir, "CN", 2026), JSON.stringify(fresh));
      let called = 0;
      const fetchImpl = (async () => {
        called++;
        return jsonResponse(nagerPayload);
      }) as unknown as typeof fetch;
      const needs = new Map([["CN", new Set(["2026"])]]);
      await syncHolidays({ cacheDir: dir, needs, now: new Date("2026-06-01T00:00:00Z"), fetchImpl });
      expect(called).toBe(0);

      // Missing cache + failing network -> one attempt, then backoff suppresses retries
      const dir2 = tempDir();
      try {
        const failures = new Map<string, number>();
        const failing = (async () => jsonResponse({}, 500)) as unknown as typeof fetch;
        await syncHolidays({ cacheDir: dir2, needs, now: new Date("2026-06-01T00:00:00Z"), fetchImpl: failing, failures });
        expect(failures.has("CN-2026")).toBe(true);
        let retried = 0;
        const failing2 = (async () => {
          retried++;
          return jsonResponse({}, 500);
        }) as unknown as typeof fetch;
        await syncHolidays({
          cacheDir: dir2,
          needs,
          now: new Date("2026-06-01T00:10:00Z"),
          fetchImpl: failing2,
          failures,
          backoffMs: 60 * 60 * 1000,
        });
        expect(retried).toBe(0);
      } finally {
        rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unknown holiday country warns once and stops requesting", async () => {
    const dir = tempDir();
    try {
      let calls = 0;
      const fetchImpl = (async () => {
        calls++;
        return jsonResponse({}, 404);
      }) as unknown as typeof fetch;
      const diagnostics: string[] = [];
      const unavailable = new Set<string>();
      const needs = new Map([["XX", new Set(["2026", "2027"])]]);
      await syncHolidays({
        cacheDir: dir,
        needs,
        now: new Date("2026-06-01T00:00:00Z"),
        fetchImpl,
        onDiagnostic: (t) => diagnostics.push(t),
        unavailable,
      });
      await syncHolidays({ cacheDir: dir, needs, now: new Date("2026-06-01T00:00:00Z"), fetchImpl, unavailable });
      expect(calls).toBe(1);
      expect(diagnostics).toHaveLength(1);
      expect(unavailable.has("XX")).toBe(true);
      expect(existsSync(join(dir, "holidays"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncHolidays aborts an in-flight fetch when the signal aborts", async () => {
    const dir = tempDir();
    try {
      let seenSignal: AbortSignal | undefined;
      const fetchImpl = (async (_url: unknown, init?: { signal?: AbortSignal }) => {
        seenSignal = init?.signal;
        await new Promise<never>((_resolve, reject) => {
          if (seenSignal?.aborted) reject(new DOMException("Aborted", "AbortError"));
          else seenSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
        return new Response("[]");
      }) as unknown as typeof fetch;
      const controller = new AbortController();
      const needs = new Map([["CN", new Set(["2026"])]]);
      const pending = syncHolidays({
        cacheDir: dir,
        needs,
        now: new Date("2026-06-01T00:00:00Z"),
        fetchImpl,
        signal: controller.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      controller.abort();
      const result = await pending;
      expect(seenSignal?.aborted).toBe(true);
      expect(result.changed).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fetchNagerHolidays reports HTTP errors and bad payloads", async () => {
    const unauthorized = (async () => jsonResponse({}, 401)) as unknown as typeof fetch;
    expect(await fetchNagerHolidays("CN", 2026, unauthorized)).toMatchObject({ ok: false, status: 401 });
    const weird = (async () => jsonResponse({ nope: true })) as unknown as typeof fetch;
    expect((await fetchNagerHolidays("CN", 2026, weird)).error).toContain("shape");
    const boom = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    expect((await fetchNagerHolidays("CN", 2026, boom)).error).toBe("boom");
  });

  test("fetchHolidays falls back to holiday-cn for China when Nager fails", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      if (String(url).startsWith("https://date.nager.at/")) return jsonResponse({}, 503);
      return jsonResponse({
        year: 2026,
        days: [
          { name: "元旦", date: "2026-01-01", isOffDay: true },
          { name: "调休", date: "2026-01-04", isOffDay: false },
          { name: "春节", date: "2026-02-17", isOffDay: true },
        ],
      });
    }) as unknown as typeof fetch;
    const result = await fetchHolidays("CN", 2026, fetchImpl);
    expect(result).toEqual({ ok: true, dates: ["2026-01-01", "2026-02-17"] });
    expect(urls[0]).toContain("date.nager.at/api/v3/PublicHolidays/2026/CN");
    expect(urls[1]).toContain("raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json");
  });

  test("fetchHolidays uses Nager when it answers and does not touch holiday-cn", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      return jsonResponse([{ date: "2026-01-01", global: true }]);
    }) as unknown as typeof fetch;
    const result = await fetchHolidays("CN", 2026, fetchImpl);
    expect(result).toEqual({ ok: true, dates: ["2026-01-01"] });
    expect(urls).toHaveLength(1);
  });

  test("fetchHolidays does not use holiday-cn for other countries", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      return jsonResponse({}, 500);
    }) as unknown as typeof fetch;
    const result = await fetchHolidays("DE", 2026, fetchImpl);
    expect(result.ok).toBe(false);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/2026/DE");
  });

  test("fetchHolidayCn tries the jsDelivr mirror when raw GitHub fails", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      const parsed = new URL(String(url));
      if (parsed.hostname === "raw.githubusercontent.com") return jsonResponse({}, 502);
      return jsonResponse({ year: 2027, days: [{ date: "2027-01-01", isOffDay: true }] });
    }) as unknown as typeof fetch;
    const result = await fetchHolidayCn(2027, fetchImpl);
    expect(result).toEqual({ ok: true, dates: ["2027-01-01"] });
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2027.json");
  });

  test("fetchHolidayCn reports both mirror failures and bad payloads", async () => {
    const bad = (async () => jsonResponse({ days: "nope" })) as unknown as typeof fetch;
    const result = await fetchHolidayCn(2026, bad);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("shape");
    const offline = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const failed = await fetchHolidayCn(2026, offline);
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe("offline");
  });

  test("fetchHolidays combines both errors for China", async () => {
    const fetchImpl = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const result = await fetchHolidays("CN", 2026, fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Nager.Date: offline");
    expect(result.error).toContain("holiday-cn: offline");
  });

  test("override file beats nager", () => {
    const rules = parseSchedule(
      JSON.stringify({
        rules: [
          {
            when: { tz: "UTC", holidays: { country: "CN", mode: "exclude", dates: ["2026-02-17"], file: "cn.jsonc" } },
            model: { providerID: "A", modelID: "peak" },
          },
          { model: { providerID: "A", modelID: "fallback" } },
        ],
      }),
    ).schedule.rules;
    const dir = tempDir();
    try {
      mkdirSync(join(dir, "holidays"), { recursive: true });
      writeFileSync(holidayCachePath(dir, "CN", 2026), JSON.stringify({ fetchedAt: "2026-01-01T00:00:00.000Z", dates: [] }));
      const overrides = new Map<string, { dates: Set<string>; years: Set<string> }>();
      addOverride(overrides, "CN", ["2026-02-17"]);
      const index = buildHolidayIndex(overrides, fileCacheReader(dir, (p) => readFileSync(p, "utf8")));
      // 2026-02-17 02:00 UTC falls in the 01:00-04:00 window on a Tuesday; it is overridden as a holiday
      const instant = new Date("2026-02-17T02:00:00Z");
      expect(pickModel(instant, rules, index)?.model.modelID).toBe("fallback");
      // The same instant without the override falls back to Nager's empty cache -> not a holiday -> peak
      expect(pickModel(instant, rules, buildHolidayIndex(new Map(), fileCacheReader(dir, (p) => readFileSync(p, "utf8"))))?.model.modelID).toBe("peak");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});