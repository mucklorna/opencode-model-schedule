import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { parseSchedule } from "./parse.ts";
import { EMPTY_HOLIDAYS, nextBoundary, pickModel, ruleIgnoringHolidays, zonedParts, type HolidayIndex, type PickResult } from "./match.ts";
import type { ModelRef, Rule } from "./types.ts";
import {
  addOverride,
  buildHolidayIndex,
  collectHolidayNeeds,
  fileCacheReader,
  loadOverrideFile,
  resolveOverridePath,
  syncHolidays,
  type CacheReader,
  type CountryOverrides,
} from "./holidays.ts";
import { formatDiagnostic } from "./diagnostics.ts";
import { describeSchedule } from "./describe.ts";
import { watchFile, type WatchHandle } from "./scheduleFile.ts";
import type { ScheduleStatus, StatusIssue } from "./status.ts";

/** Result of checking a rule's model against the live model registry. */
export type ModelCheck = { ok: true } | { ok: false; diagnostic: string };

/** Validates a model reference; built from `ctx.model.list()` / `ctx.provider.list()`. */
export type ModelValidator = (ref: ModelRef) => ModelCheck | Promise<ModelCheck>;

export interface TimerApi {
  setTimer(fn: () => void, delayMs: number): () => void;
  setInterval(fn: () => void, delayMs: number): () => void;
}

export const defaultTimers: TimerApi = {
  setTimer(fn, delayMs) {
    const handle = setTimeout(fn, delayMs);
    return () => clearTimeout(handle);
  },
  setInterval(fn, delayMs) {
    const handle = setInterval(fn, delayMs);
    return () => clearInterval(handle);
  },
};

export type WatchImpl = (path: string, onChange: () => void, debounceMs?: number) => WatchHandle;

export interface EngineDeps {
  readonly scheduleFile: string;
  readonly intervalMinutes: number;
  /** Builds a fresh validator from the current model registry. */
  readonly validate: () => Promise<ModelValidator>;
  readonly onReload: () => Promise<void> | void;
  /** Called after every refresh with the current status. */
  readonly onStatus?: (status: ScheduleStatus) => void;
  readonly now?: () => Date;
  readonly localTz?: string;
  readonly warn?: (text: string) => void;
  readonly readSchedule?: (path: string) => Promise<string>;
  readonly readOverride?: (path: string) => Promise<string>;
  readonly readCacheSync?: (path: string) => string;
  readonly fetchImpl?: typeof fetch;
  readonly cacheDir: string;
  readonly backoffMs?: number;
  readonly maxAgeMs?: number;
  readonly timers?: TimerApi;
  readonly watch?: WatchImpl;
  readonly debounceMs?: number;
}

export function buildHolidayPieces(
  rules: readonly Rule[],
  overrideDates: ReadonlyMap<string, readonly string[]>,
): CountryOverrides {
  const overrides = new Map<string, { dates: Set<string>; years: Set<string> }>();
  for (const rule of rules) {
    const cond = rule.when?.holidays;
    if (!cond) continue;
    if (cond.dates && cond.dates.length > 0) addOverride(overrides, cond.country, cond.dates);
    if (cond.file) {
      const dates = overrideDates.get(resolveOverridePath(rule.sourceFile, cond.file));
      if (dates && dates.length > 0) addOverride(overrides, cond.country, dates);
    }
  }
  return overrides;
}

const MAX_TIMER_MS = 12 * 60 * 60 * 1000;

export class ModelScheduleEngine {
  private readonly deps: EngineDeps;
  private readonly warn: (text: string) => void;
  private readonly now: () => Date;
  private readonly localTz: string;
  private readonly timers: TimerApi;
  private readonly watchImpl: WatchImpl;
  private readonly watchedPaths = new Map<string, WatchHandle>();
  private rules: readonly Rule[] = [];
  private holidays: HolidayIndex = EMPTY_HOLIDAYS;
  private overrides: CountryOverrides = new Map();
  private selected: PickResult | undefined;
  private hasGoodSchedule = false;
  /** Current warnings, rebuilt on every refresh. */
  private currentWarnings = new Set<string>();
  /** Warnings from the background holiday sync, kept until the next sync starts. */
  private syncWarnings = new Set<string>();
  /** Warnings already printed to the server log (kept across refreshes to avoid spam). */
  private readonly loggedDiagnostics = new Set<string>();
  private readonly cleanups: Array<() => void> = [];
  private readonly abort = new AbortController();
  private disposed = false;
  private chain: Promise<unknown> = Promise.resolve();
  private syncing = false;
  private pendingSync: { rules: readonly Rule[]; now: Date } | undefined;
  private readonly failures = new Map<string, number>();
  private readonly unavailable = new Set<string>();
  private boundaryTimer: (() => void) | undefined;
  private nextBoundaryAt: Date | undefined;
  private totalRules = 0;
  private issues: StatusIssue[] = [];
  private lastError: string | undefined;
  private sourceState: "ok" | "missing" | "invalid" = "missing";
  private lastGoodKept = false;
  private lastUpdatedAt: string | undefined;
  private statusListener: ((status: ScheduleStatus) => void) | undefined;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.warn = deps.warn ?? ((text) => console.warn(formatDiagnostic(text)));
    this.now = deps.now ?? (() => new Date());
    this.localTz = deps.localTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.timers = deps.timers ?? defaultTimers;
    this.watchImpl = deps.watch ?? ((path, onChange, debounceMs) => watchFile(path, onChange, debounceMs ?? 500));
  }

  currentModel(): ModelRef | undefined {
    return this.selected?.model;
  }

  /** Current status for RPC, TUI and GUI. */
  status(): ScheduleStatus {
    const warnings = [...this.currentWarnings, ...this.syncWarnings].filter((text) => text !== this.lastError);
    return {
      scheduleFile: this.deps.scheduleFile,
      current: this.selected
        ? {
            providerID: this.selected.model.providerID,
            modelID: this.selected.model.modelID,
            ruleIndex: this.selected.ruleIndex,
          }
        : null,
      nextBoundary: this.nextBoundaryAt ? this.nextBoundaryAt.toISOString() : null,
      rules: this.rules.length,
      totalRules: this.totalRules,
      schedule: describeSchedule(this.rules, this.selected?.ruleIndex),
      warnings,
      error: this.lastError ?? null,
      issues: [...this.issues],
      state: this.sourceState,
      lastGoodKept: this.lastGoodKept,
      updatedAt: this.lastUpdatedAt ?? this.now().toISOString(),
    };
  }

  /** Serialize refreshes so overlapping triggers cannot race. */
  refresh(_reason = "manual"): Promise<{ changed: boolean }> {
    const next = this.chain.then(() => this.refreshOnce());
    this.chain = next.catch(() => undefined);
    return next;
  }

  private publishStatus(): void {
    if (this.disposed) return;
    try {
      (this.statusListener ?? this.deps.onStatus)?.(this.status());
    } catch {
      // UI subscribers must never break routing
    }
  }

  /** Replace the status listener after construction (used to hook RPC in). */
  setStatusListener(listener: (status: ScheduleStatus) => void): void {
    this.statusListener = listener;
  }

  private async refreshOnce(): Promise<{ changed: boolean }> {
    if (this.disposed) return { changed: false };
    try {
      return await this.refreshInner();
    } catch (error) {
      const message = `Couldn't refresh the schedule: ${String(error)}`;
      this.lastError = message;
      this.currentWarnings.add(message);
      this.issues = [{ level: "error", code: "refresh-failed", message }, ...this.issues];
      this.logOnce(message);
      throw error;
    } finally {
      const now = this.now();
      if (!this.disposed) this.scheduleNextBoundary(now);
      this.lastUpdatedAt = now.toISOString();
      this.pruneLogged();
      this.publishStatus();
    }
  }

  /** Forget diagnostics that no longer apply so they are logged again if they recur. */
  private pruneLogged(): void {
    for (const text of [...this.loggedDiagnostics]) {
      if (!this.currentWarnings.has(text) && !this.syncWarnings.has(text)) this.loggedDiagnostics.delete(text);
    }
  }

  private async refreshInner(): Promise<{ changed: boolean }> {
    const now = this.now();
    this.currentWarnings = new Set();
    this.issues = [];
    let text: string;
    try {
      text = this.deps.readSchedule ? await this.deps.readSchedule(this.deps.scheduleFile) : await readFile(this.deps.scheduleFile, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      const missing = code === "ENOENT";
      const message = missing ? "Schedule file not found" : "Schedule file can't be read";
      this.setFailure({
        level: "error",
        code: missing ? "file-missing" : "file-unreadable",
        message,
        path: this.deps.scheduleFile,
      });
      if (!this.hasGoodSchedule) {
        this.rules = [];
        this.holidays = EMPTY_HOLIDAYS;
        this.overrides = new Map();
        this.totalRules = 0;
        this.applySelection(undefined);
        this.sourceState = missing ? "missing" : "invalid";
        this.lastGoodKept = false;
      } else {
        this.lastGoodKept = true;
      }
      return { changed: false };
    }

    const parsed = parseSchedule(text, this.deps.scheduleFile);
    if (parsed.error) {
      this.setFailure({ level: "error", code: parsed.error.code, message: parsed.error.message, path: this.deps.scheduleFile });
      if (this.hasGoodSchedule) {
        this.lastGoodKept = true;
        this.sourceState = "ok";
        return { changed: false };
      }
      this.totalRules = 0;
      this.rules = [];
      this.holidays = EMPTY_HOLIDAYS;
      this.overrides = new Map();
      this.applySelection(undefined);
      this.sourceState = "invalid";
      this.lastGoodKept = false;
      return { changed: false };
    }
    this.lastError = undefined;
    this.lastGoodKept = false;
    this.sourceState = "ok";
    for (const diagnostic of parsed.diagnostics) this.warnCurrent(diagnostic);
    if (parsed.schedule.rules.length === 0) {
      this.setFailure({
        level: "error",
        code: "no-valid-rules",
        message: "Every rule in the schedule file is invalid — the default model stays unchanged",
        path: this.deps.scheduleFile,
      });
      if (this.hasGoodSchedule) {
        this.lastGoodKept = true;
        return { changed: false };
      }
      this.totalRules = 0;
      this.rules = [];
      this.holidays = EMPTY_HOLIDAYS;
      this.overrides = new Map();
      this.applySelection(undefined);
      this.sourceState = "invalid";
      return { changed: false };
    }

    // Validate models before touching any state: a failed validation or an
    // unavailable provider must not leave a half-applied schedule behind.
    const validator = await this.deps.validate();
    const validRules: Rule[] = [];
    for (const rule of parsed.schedule.rules) {
      const check = await validator(rule.model);
      if (check.ok) validRules.push(rule);
      else this.warnCurrent(check.diagnostic);
    }
    if (this.disposed) return { changed: false };
    if (validRules.length === 0) {
      this.setFailure({
        level: "error",
        code: "no-valid-rules",
        message: "No rule matches an available provider and model — the default model stays unchanged",
      });
      if (this.hasGoodSchedule) {
        this.lastGoodKept = true;
        return { changed: false };
      }
      this.totalRules = parsed.schedule.rules.length;
      this.rules = [];
      this.holidays = EMPTY_HOLIDAYS;
      this.overrides = new Map();
      this.applySelection(undefined);
      this.sourceState = "invalid";
      return { changed: false };
    }

    const overrideDates = new Map<string, readonly string[]>();
    const overrideDiagnostics: string[] = [];
    const overridePaths = new Set<string>();
    const readOverride = this.deps.readOverride ?? ((path: string) => readFile(path, "utf8"));
    for (const rule of validRules) {
      const file = rule.when?.holidays?.file;
      if (!file) continue;
      const path = resolveOverridePath(parsed.schedule.sourceFile, file);
      overridePaths.add(path);
      this.watchPath(path);
      if (overrideDates.has(path)) continue;
      const loaded = await loadOverrideFile(path, readOverride);
      overrideDiagnostics.push(...loaded.diagnostics);
      if (loaded.dates) overrideDates.set(path, loaded.dates);
    }
    for (const diagnostic of overrideDiagnostics) this.warnCurrent(diagnostic);
    if (this.disposed) return { changed: false };
    const overrides = buildHolidayPieces(validRules, overrideDates);
    const holidays = buildHolidayIndex(overrides, this.cacheReader());

    // Commit the new snapshot atomically after all awaits.
    this.hasGoodSchedule = true;
    this.totalRules = parsed.schedule.rules.length;
    this.overrides = overrides;
    this.holidays = holidays;
    this.rules = validRules;
    this.pruneWatchers(new Set([this.deps.scheduleFile, ...overridePaths]));
    // Re-arm the schedule watcher too: the file or its directory may have
    // appeared only now (a failed watcher at start never retried itself).
    this.watchPath(this.deps.scheduleFile);

    const selected = pickModel(now, validRules, holidays);
    this.warnMissingHolidays(now, validRules, holidays);
    const changed = this.applySelection(selected);
    this.kickHolidaySync(validRules, now);
    return { changed };
  }

  private pruneWatchers(keep: ReadonlySet<string>): void {
    for (const [path, handle] of [...this.watchedPaths]) {
      if (keep.has(path)) continue;
      try {
        handle.close();
      } catch {
        // ignore cleanup failures
      }
      this.watchedPaths.delete(path);
    }
  }

  private cacheReader(): CacheReader {
    const readSync = this.deps.readCacheSync ?? ((path: string) => readFileSync(path, "utf8"));
    return fileCacheReader(this.deps.cacheDir, readSync);
  }

  private warnMissingHolidays(now: Date, rules: readonly Rule[], holidays: HolidayIndex): void {
    for (const rule of rules) {
      const cond = rule.when?.holidays;
      if (!cond || !ruleIgnoringHolidays(now, rule)) continue;
      const parts = zonedParts(now, rule.when?.tz);
      if (holidays.hasHoliday(cond.country, parts.date) !== undefined) continue;
      this.warnCurrent(
        `holiday data for ${cond.country} ${parts.date} is unavailable; rule ${rule.index} is skipped (add holidays.dates or holidays.file)`,
      );
    }
  }

  private applySelection(selected: PickResult | undefined): boolean {
    const before = this.selected ? `${this.selected.model.providerID}/${this.selected.model.modelID}` : undefined;
    const after = selected ? `${selected.model.providerID}/${selected.model.modelID}` : undefined;
    const changed = before !== after;
    this.selected = selected;
    return changed;
  }

  private scheduleNextBoundary(now: Date): void {
    if (this.boundaryTimer) {
      this.boundaryTimer();
      this.boundaryTimer = undefined;
    }
    if (this.disposed) return;
    const boundary = nextBoundary(now, this.rules, this.holidays);
    this.nextBoundaryAt = boundary;
    const delay = boundary
      ? Math.max(0, Math.min(boundary.getTime() - now.getTime(), MAX_TIMER_MS))
      : MAX_TIMER_MS;
    this.boundaryTimer = this.timers.setTimer(() => {
      this.boundaryTimer = undefined;
      // Re-arm even if the refresh itself fails, so a transient error does not stop routing.
      this.reloadIfChanged(this.refresh("boundary"), "Couldn't reload the model after a boundary change");
    }, delay);
  }

  private reloadIfChanged(pending: Promise<{ changed: boolean }>, errorLabel: string): void {
    void pending
      .then(async (result) => {
        if (!result.changed || this.disposed) return;
        try {
          await this.deps.onReload();
        } catch (error) {
          this.warnCurrent(`${errorLabel}: ${String(error)}`);
        }
      })
      // Refresh errors are already recorded and logged by refreshOnce.
      .catch(() => undefined);
  }

  private kickHolidaySync(rules: readonly Rule[], now: Date): void {
    if (this.disposed) return;
    if (this.syncing) {
      this.pendingSync = { rules, now };
      return;
    }
    const overridden = new Map<string, Set<string>>();
    for (const [country, entry] of this.overrides) overridden.set(country, new Set(entry.years));
    const needs = collectHolidayNeeds(rules, now, this.localTz, overridden);
    if (needs.size === 0) {
      this.syncWarnings = new Set();
      this.pendingSync = undefined;
      return;
    }
    this.syncing = true;
    this.pendingSync = undefined;
    this.syncWarnings = new Set();
    void syncHolidays({
      cacheDir: this.deps.cacheDir,
      needs,
      now,
      ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
      ...(this.deps.backoffMs !== undefined ? { backoffMs: this.deps.backoffMs } : {}),
      ...(this.deps.maxAgeMs !== undefined ? { maxAgeMs: this.deps.maxAgeMs } : {}),
      onDiagnostic: (text) => {
        this.syncWarnings.add(text);
        this.logOnce(text);
      },
      failures: this.failures,
      unavailable: this.unavailable,
      signal: this.abort.signal,
    })
      .then((result) => {
        this.syncing = false;
        if (result.changed && !this.disposed) {
          this.reloadIfChanged(this.refresh("holidays"), "Couldn't reload the model after a holiday update");
        } else {
          if (this.syncWarnings.size > 0) this.publishStatus();
          this.flushPendingSync();
        }
      })
      .catch((error) => {
        this.syncing = false;
        const text = `holiday sync failed: ${String(error)}`;
        this.syncWarnings.add(text);
        this.logOnce(text);
        this.publishStatus();
        this.flushPendingSync();
      });
  }

  private flushPendingSync(): void {
    const pending = this.pendingSync;
    if (!pending || this.disposed || this.syncing) return;
    this.pendingSync = undefined;
    this.kickHolidaySync(pending.rules, this.now());
  }

  private setFailure(issue: StatusIssue): void {
    this.issues = [issue, ...this.issues];
    this.lastError = issue.message;
    const text = issue.path && !issue.message.includes(issue.path) ? `${issue.message} (${issue.path})` : issue.message;
    this.logOnce(text);
  }

  /** Add a warning to the current status and print it once per distinct text. */
  private warnCurrent(text: string): void {
    this.currentWarnings.add(text);
    this.issues.push({ level: "warning", code: "warning", message: text });
    this.logOnce(text);
  }

  private logOnce(text: string): void {
    if (this.loggedDiagnostics.has(text)) return;
    this.loggedDiagnostics.add(text);
    this.warn(text);
  }

  /** Start watching the schedule file and any `holidays.file` override files. */
  private watchPath(path: string): void {
    if (this.disposed) return;
    const existing = this.watchedPaths.get(path);
    if (existing && existing.active !== false) return;
    if (existing) {
      try {
        existing.close();
      } catch {
        // ignore cleanup failures
      }
      this.watchedPaths.delete(path);
    }
    const handle = this.watchImpl(
      path,
      () => this.reloadIfChanged(this.refresh("file"), "Couldn't reload the model after the schedule file changed"),
      this.deps.debounceMs ?? 500,
    );
    this.watchedPaths.set(path, handle);
  }

  /** Start the schedule watcher and the heartbeat interval. */
  start(): void {
    if (this.disposed) return;
    this.cleanups.push(
      this.timers.setInterval(() => {
        this.reloadIfChanged(this.refresh("heartbeat"), "Couldn't reload the model");
      }, Math.max(1, this.deps.intervalMinutes) * 60_000),
    );
    this.watchPath(this.deps.scheduleFile);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    for (const cleanup of this.cleanups) {
      try {
        cleanup();
      } catch {
        // ignore cleanup failures
      }
    }
    this.cleanups.length = 0;
    for (const handle of this.watchedPaths.values()) {
      try {
        handle.close();
      } catch {
        // ignore cleanup failures
      }
    }
    this.watchedPaths.clear();
    if (this.boundaryTimer) {
      this.boundaryTimer();
      this.boundaryTimer = undefined;
    }
    this.rules = [];
    this.selected = undefined;
  }
}

export type { HolidayIndex, ModelRef };