import {
  weekdayFromIntl,
  type Day,
  type HolidaysCond,
  type MinuteWindow,
  type ModelRef,
  type Rule,
} from "./types.ts";

/** Holiday lookup: `true` — holiday, `false` — not a holiday, `undefined` — unknown. */
export interface HolidayIndex {
  hasHoliday(country: string, date: string): boolean | undefined;
}

export const EMPTY_HOLIDAYS: HolidayIndex = { hasHoliday: () => undefined };

const MINUTE_MS = 60_000;

/** Local wall-clock parts in a time zone. */
export interface ZonedParts {
  readonly minutesOfDay: number;
  readonly weekday: Day;
  /** `YYYY-MM-DD` local date. */
  readonly date: string;
}

let cachedLocalZone: string | undefined;

/** Server local IANA zone (resolved once). */
export function localTimeZone(): string {
  if (!cachedLocalZone) cachedLocalZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return cachedLocalZone;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    formatterCache.set(tz, formatter);
  }
  return formatter;
}

/** Wall-clock parts of `now` in `tz` (no tz argument → server local zone). */
export function zonedParts(now: Date, tz?: string): ZonedParts {
  const formatter = formatterFor(tz ?? localTimeZone());
  const parts = formatter.formatToParts(now);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let weekday: Day | undefined;
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "weekday":
        weekday = weekdayFromIntl(part.value);
        break;
    }
  }
  if (!weekday) throw new Error(`cannot resolve weekday for ${tz ?? "local"}`);
  const date = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { minutesOfDay: hour * 60 + minute, weekday, date };
}

/**
 * Convert wall-clock time in `tz` to a UTC instant. Handles DST gaps and folds:
 * a time inside a gap resolves to the first instant with the same wall clock
 * on the far side of the gap; an ambiguous time resolves to the first occurrence.
 */
export function zonedWallToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const targetWall = Date.UTC(year, month - 1, day, hour, minute) / MINUTE_MS;
  const guess = new Date(targetWall * MINUTE_MS);
  let result = guess;
  for (let pass = 0; pass < 3; pass++) {
    const parts = zonedParts(result, tz);
    // Wall-clock minutes of `result` as if it were UTC, minus the timezone offset.
    const wallAtResult = Date.UTC(
      Number(parts.date.slice(0, 4)),
      Number(parts.date.slice(5, 7)) - 1,
      Number(parts.date.slice(8, 10)),
    ) / MINUTE_MS + parts.minutesOfDay;
    const offset = wallAtResult - Math.floor(result.getTime() / MINUTE_MS);
    const candidate = new Date((targetWall - offset) * MINUTE_MS);
    if (candidate.getTime() === result.getTime()) return candidate;
    result = candidate;
  }
  return result;
}

/** Half-open minutes-of-day window `[start, end)`; crosses midnight when `start > end`. */
export function windowContains(window: MinuteWindow, minutesOfDay: number): boolean {
  if (window.start < window.end) return minutesOfDay >= window.start && minutesOfDay < window.end;
  return minutesOfDay >= window.start || minutesOfDay < window.end;
}

function dateRangeContains(range: { from: string; to: string }, date: string): boolean {
  return date >= range.from && date <= range.to;
}

function holidaysMatch(cond: HolidaysCond, holidays: HolidayIndex, date: string): boolean {
  const known = holidays.hasHoliday(cond.country, date);
  if (known === undefined) return false;
  return cond.mode === "include" ? known : !known;
}

/** Does `rule` match the wall-clock `parts` (with holidays resolved for its date)? */
export function ruleMatchesParts(parts: ZonedParts, rule: Rule, holidays: HolidayIndex): boolean {
  const when = rule.when;
  if (!when) return true;
  if (when.windows && !when.windows.some((window) => windowContains(window, parts.minutesOfDay))) return false;
  if (when.days && !when.days.includes(parts.weekday)) return false;
  if (when.dateRange && !dateRangeContains(when.dateRange, parts.date)) return false;
  if (when.holidays && !holidaysMatch(when.holidays, holidays, parts.date)) return false;
  return true;
}

/** Does `rule` match the instant `now`? */
export function ruleMatches(now: Date, rule: Rule, holidays: HolidayIndex): boolean {
  const when = rule.when;
  if (!when) return true;
  return ruleMatchesParts(zonedParts(now, when.tz), rule, holidays);
}

export interface PickResult {
  readonly model: ModelRef;
  readonly ruleIndex: number;
}

/** First matching rule wins. */
export function pickModel(
  now: Date,
  rules: readonly Rule[],
  holidays: HolidayIndex = EMPTY_HOLIDAYS,
): PickResult | undefined {
  for (const rule of rules) {
    if (ruleMatches(now, rule, holidays)) return { model: rule.model, ruleIndex: rule.index };
  }
  return undefined;
}

/** A rule whose `when` matches when every holiday condition is ignored. */
export function ruleIgnoringHolidays(now: Date, rule: Rule): boolean {
  const when = rule.when;
  if (!when) return true;
  const { holidays: _holidays, ...withoutHolidays } = when;
  const stripped: Rule =
    Object.keys(withoutHolidays).length > 0
      ? { model: rule.model, index: rule.index, when: withoutHolidays }
      : { model: rule.model, index: rule.index };
  return ruleMatches(now, stripped, EMPTY_HOLIDAYS);
}

/**
 * Earliest minute boundary strictly after `now` at which `pickModel` may change
 * model or active rule. Returns `undefined` when no change happens within
 * `maxMinutes`, so callers can tell "no known boundary" from a real one.
 *
 * `zonedParts` is computed once per minute per distinct zone (not per rule).
 */
export function nextBoundary(
  now: Date,
  rules: readonly Rule[],
  holidays: HolidayIndex = EMPTY_HOLIDAYS,
  maxMinutes = 8 * 24 * 60,
): Date | undefined {
  if (rules.length === 0) return undefined;
  const zones = [...new Set(rules.map((rule) => rule.when?.tz ?? localTimeZone()))];
  const currentKey = selectionKey(pickModel(now, rules, holidays));
  const start = (Math.floor(now.getTime() / MINUTE_MS) + 1) * MINUTE_MS;
  const partsByZone = new Map<string, ZonedParts>();
  for (let step = 0; step < maxMinutes; step++) {
    const candidate = new Date(start + step * MINUTE_MS);
    for (const zone of zones) partsByZone.set(zone, zonedParts(candidate, zone));
    const picked = pickFromParts(partsByZone, rules, holidays);
    if (selectionKey(picked) !== currentKey) return candidate;
  }
  return undefined;
}

function pickFromParts(
  partsByZone: ReadonlyMap<string, ZonedParts>,
  rules: readonly Rule[],
  holidays: HolidayIndex,
): PickResult | undefined {
  for (const rule of rules) {
    const parts = partsByZone.get(rule.when?.tz ?? localTimeZone());
    if (parts && ruleMatchesParts(parts, rule, holidays)) return { model: rule.model, ruleIndex: rule.index };
  }
  return undefined;
}

function selectionKey(picked: PickResult | undefined): string {
  return picked ? `${picked.model.providerID}/${picked.model.modelID}#${picked.ruleIndex}` : "";
}
