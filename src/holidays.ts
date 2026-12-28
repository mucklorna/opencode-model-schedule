import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import { homedir } from "node:os";
import { parseOverrideDates } from "./parse.ts";
import type { HolidayIndex } from "./match.ts";

/** One cached country-year response from Nager.Date. */
export interface HolidayCacheEntry {
  readonly fetchedAt: string;
  readonly dates: readonly string[];
}

/** Per-country override: explicit dates and years that shadow Nager.Date. */
export interface CountryOverride {
  readonly dates: ReadonlySet<string>;
  readonly years: ReadonlySet<string>;
}

export type CountryOverrides = ReadonlyMap<string, CountryOverride>;

const NAGER_URL = "https://date.nager.at/api/v3/PublicHolidays";
/** Fallback source for China, tried only when Nager.Date does not answer. */
export const HOLIDAY_CN_URLS = [
  "https://raw.githubusercontent.com/NateScarlet/holiday-cn/master",
  "https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master",
] as const;
export const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RETRY_BACKOFF_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

/** Merge override dates for a country into the accumulator. */
export function addOverride(overrides: Map<string, { dates: Set<string>; years: Set<string> }>, country: string, dates: readonly string[]): void {
  let entry = overrides.get(country);
  if (!entry) {
    entry = { dates: new Set(), years: new Set() };
    overrides.set(country, entry);
  }
  for (const date of dates) {
    entry.dates.add(date);
    const year = date.slice(0, 4);
    if (/^\d{4}$/.test(year)) entry.years.add(year);
  }
}

/** Resolve a schedule's `holidays.file` relative to the schedule file. */
export function resolveOverridePath(scheduleFile: string | undefined, file: string): string {
  if (file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file) || file.startsWith("\\\\")) return file;
  if (!scheduleFile) return file;
  if (scheduleFile.includes("\\")) {
    const base = win32.dirname(scheduleFile);
    if (base === "." || base === "") return file;
    return win32.join(base, file);
  }
  const base = posix.dirname(scheduleFile);
  if (base === "." || base === "") return posix.normalize(file);
  return posix.join(base, file);
}

/** Load override dates from a user file; returns `undefined` when the file is missing or invalid. */
export async function loadOverrideFile(
  path: string,
  readFileImpl: (path: string) => Promise<string> = (p) => readFile(p, "utf8"),
): Promise<{ dates?: string[]; diagnostics: string[] }> {
  let text: string;
  try {
    text = await readFileImpl(path);
  } catch {
    return { diagnostics: [`holidays override file not found: ${path}`] };
  }
  const parsed = parseOverrideDates(text);
  const diagnostics = parsed.diagnostics.map((item) => `${path}: ${item}`);
  if (diagnostics.length > 0 && parsed.dates.length === 0) return { diagnostics };
  return { dates: parsed.dates, diagnostics };
}

/** Default cache directory: `$XDG_CACHE_HOME/opencode` or `~/.cache/opencode`. */
export function resolveCacheDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const xdg = env.XDG_CACHE_HOME;
  if (xdg && xdg.trim() !== "") return join(xdg, "opencode");
  return join(home, ".cache", "opencode");
}

export function holidayCachePath(cacheDir: string, country: string, year: number | string): string {
  return join(cacheDir, "holidays", `${country.toUpperCase()}-${year}.json`);
}

function parseCacheEntry(text: string): HolidayCacheEntry | undefined {
  try {
    const raw = JSON.parse(text) as { fetchedAt?: unknown; dates?: unknown };
    if (typeof raw.fetchedAt !== "string" || !Array.isArray(raw.dates)) return undefined;
    const dates = raw.dates.filter((item): item is string => typeof item === "string");
    return { fetchedAt: raw.fetchedAt, dates };
  } catch {
    return undefined;
  }
}

export type CacheReader = (country: string, year: string) => HolidayCacheEntry | undefined;

/** Synchronous cache reader backed by the filesystem. */
export function fileCacheReader(cacheDir: string, readSync: (path: string) => string): CacheReader {
  const memo = new Map<string, HolidayCacheEntry | null>();
  return (country, year) => {
    const key = `${country}-${year}`;
    if (memo.has(key)) return memo.get(key) ?? undefined;
    let entry: HolidayCacheEntry | undefined;
    try {
      entry = parseCacheEntry(readSync(holidayCachePath(cacheDir, country, year)));
    } catch {
      entry = undefined;
    }
    memo.set(key, entry ?? null);
    return entry;
  };
}

/** Build a HolidayIndex from overrides and the yearly cache. */
export function buildHolidayIndex(overrides: CountryOverrides, readCache: CacheReader): HolidayIndex {
  return {
    hasHoliday(country, date) {
      const cc = country.toUpperCase();
      const override = overrides.get(cc);
      if (override) {
        if (override.dates.has(date)) return true;
        if (override.years.has(date.slice(0, 4))) return false;
      }
      const entry = readCache(cc, date.slice(0, 4));
      if (!entry) return undefined;
      return entry.dates.includes(date);
    },
  };
}

export interface NagerFetchResult {
  readonly ok: boolean;
  readonly dates?: string[];
  readonly status?: number;
  readonly error?: string;
}

async function fetchJson(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: true; payload: unknown } | NagerFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) {
      return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    }
    return { ok: true, payload: (await response.json()) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Fetch global public holidays for a country-year from Nager.Date. */
export async function fetchNagerHolidays(
  country: string,
  year: number,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = FETCH_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<NagerFetchResult> {
  const url = `${NAGER_URL}/${year}/${encodeURIComponent(country.toUpperCase())}`;
  const response = await fetchJson(url, fetchImpl, timeoutMs, signal);
  if (!response.ok) return response;
  if (!("payload" in response)) return response;
  if (!Array.isArray(response.payload)) return { ok: false, error: "unexpected response shape" };
  const dates: string[] = [];
  for (const item of response.payload) {
    if (item && typeof item === "object" && (item as { global?: unknown }).global === true) {
      const date = (item as { date?: unknown }).date;
      if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && !dates.includes(date)) dates.push(date);
    }
  }
  return { ok: true, dates };
}

/**
 * Fetch Chinese public holidays from NateScarlet/holiday-cn: a JSON object
 * `{ year, days: [{ date, isOffDay }] }`. Only `isOffDay: true` days are
 * holidays; adjusted working weekends are ignored. Tries the mirrors in order.
 */
export async function fetchHolidayCn(
  year: number,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = FETCH_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<NagerFetchResult> {
  let lastError: NagerFetchResult = { ok: false, error: "no source tried" };
  for (const base of HOLIDAY_CN_URLS) {
    const response = await fetchJson(`${base}/${year}.json`, fetchImpl, timeoutMs, signal);
    if (!response.ok) {
      lastError = response;
      if (signal?.aborted) return lastError;
      continue;
    }
    if (!("payload" in response)) {
      lastError = response;
      continue;
    }
    const payload = response.payload as { days?: unknown } | null;
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.days)) {
      lastError = { ok: false, error: "unexpected response shape" };
      continue;
    }
    const dates: string[] = [];
    for (const item of payload.days) {
      if (!item || typeof item !== "object") continue;
      const day = item as { date?: unknown; isOffDay?: unknown };
      if (day.isOffDay === true && typeof day.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.date) && !dates.includes(day.date)) {
        dates.push(day.date);
      }
    }
    return { ok: true, dates };
  }
  return lastError;
}

/** Fetch holidays for a country-year, falling back to holiday-cn for China. */
export async function fetchHolidays(
  country: string,
  year: number,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = FETCH_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<NagerFetchResult> {
  const primary = await fetchNagerHolidays(country, year, fetchImpl, timeoutMs, signal);
  if (primary.ok || signal?.aborted) return primary;
  if (country.toUpperCase() !== "CN") return primary;
  const fallback = await fetchHolidayCn(year, fetchImpl, timeoutMs, signal);
  if (fallback.ok) return fallback;
  return {
    ok: false,
    status: 400 <= (primary.status ?? 0) && (primary.status ?? 0) < 500 ? primary.status : undefined,
    error: `Nager.Date: ${primary.error ?? "error"}; holiday-cn: ${fallback.error ?? "error"}`,
  };
}

export interface HolidaySyncOptions {
  readonly cacheDir: string;
  /** Country → years that need cache entries. */
  readonly needs: ReadonlyMap<string, ReadonlySet<string>>;
  readonly now: Date;
  readonly fetchImpl?: typeof fetch;
  readonly maxAgeMs?: number;
  readonly backoffMs?: number;
  readonly onDiagnostic?: (text: string) => void;
  readonly signal?: AbortSignal;
  /** Persisted failure timestamps per `CC-YYYY`; updated in place. */
  readonly failures?: Map<string, number>;
  /** Persisted "country not found" markers; updated in place. */
  readonly unavailable?: Set<string>;
}

/**
 * Refresh stale or missing holiday cache entries in the background.
 * Network errors keep stale cache entries; 400/404 mark the country unavailable
 * for this session; repeated failures back off for `backoffMs`.
 */
export async function syncHolidays(options: HolidaySyncOptions): Promise<{ changed: boolean }> {
  const {
    cacheDir,
    needs,
    now,
    fetchImpl = fetch,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    backoffMs = DEFAULT_RETRY_BACKOFF_MS,
    failures = new Map<string, number>(),
    unavailable = new Set<string>(),
  } = options;
  let changed = false;
  for (const [rawCountry, years] of needs) {
    const country = rawCountry.toUpperCase();
    if (unavailable.has(country)) continue;
    for (const rawYear of years) {
      if (options.signal?.aborted) return { changed };
      const year = Number(rawYear);
      if (!Number.isInteger(year)) continue;
      const key = `${country}-${year}`;
      const path = holidayCachePath(cacheDir, country, year);
      let existing: HolidayCacheEntry | undefined;
      try {
        existing = parseCacheEntry(await readFile(path, "utf8"));
      } catch {
        existing = undefined;
      }
      if (existing) {
        const age = now.getTime() - new Date(existing.fetchedAt).getTime();
        if (Number.isFinite(age) && age >= 0 && age < maxAgeMs) continue;
      }
      const lastFailure = failures.get(key);
      if (lastFailure !== undefined && now.getTime() - lastFailure < backoffMs) continue;
      const result = await fetchHolidays(country, year, fetchImpl, FETCH_TIMEOUT_MS, options.signal);
      if (options.signal?.aborted) return { changed };
      if (result.ok && result.dates) {
        const temp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        try {
          await mkdir(join(cacheDir, "holidays"), { recursive: true });
          const entry: HolidayCacheEntry = { fetchedAt: now.toISOString(), dates: result.dates };
          await writeFile(temp, JSON.stringify(entry, null, 2), "utf8");
          await rename(temp, path);
          failures.delete(key);
          changed = true;
        } catch (error) {
          await rm(temp, { force: true }).catch(() => undefined);
          failures.set(key, now.getTime());
          options.onDiagnostic?.(`cannot write holidays cache ${country} ${year}: ${String(error)}`);
        }
      } else if (result.status === 400 || result.status === 404) {
        unavailable.add(country);
        options.onDiagnostic?.(`holidays for country "${country}" unavailable (${result.error ?? "HTTP error"})`);
        break;
      } else {
        failures.set(key, now.getTime());
        if (!existing) {
          options.onDiagnostic?.(`cannot fetch holidays ${country} ${year}: ${result.error ?? "network error"}`);
        }
      }
    }
  }
  return { changed };
}

/**
 * Collect country → years that rules need (current and next year).
 * Years covered by an override (`dates` or file) are excluded: the override
 * replaces Nager.Date for those country-years.
 */
export function collectHolidayNeeds(
  rules: readonly { when?: { tz?: string; holidays?: { country: string } } }[],
  now: Date,
  localTz: string,
  overriddenYears: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): Map<string, Set<string>> {
  const needs = new Map<string, Set<string>>();
  const yearCache = new Map<string, number>();
  const yearOf = (tz: string) => {
    let year = yearCache.get(tz);
    if (year === undefined) {
      year = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric" }).format(now));
      yearCache.set(tz, year);
    }
    return year;
  };
  for (const rule of rules) {
    const cond = rule.when?.holidays;
    if (!cond) continue;
    const country = cond.country.toUpperCase();
    const year = yearOf(rule.when?.tz ?? localTz);
    const skip = overriddenYears.get(country);
    const candidates = [String(year), String(year + 1)].filter((candidate) => !skip?.has(candidate));
    if (candidates.length === 0) continue;
    let years = needs.get(country);
    if (!years) {
      years = new Set();
      needs.set(country, years);
    }
    for (const candidate of candidates) years.add(candidate);
  }
  return needs;
}