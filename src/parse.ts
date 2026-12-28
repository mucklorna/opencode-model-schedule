import { parseJsoncFriendly } from "./jsonc.ts";
import {
  isValidDateString,
  isValidIanaTimeZone,
  parseDay,
  type Day,
  type HolidaysCond,
  type MinuteWindow,
  type ModelRef,
  type ParseResult,
  type Rule,
  type Schedule,
  type When,
} from "./types.ts";

const WINDOW_RE = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;

function parseWindow(raw: string, ruleNo: number, diagnostics: string[]): MinuteWindow | undefined {
  const match = WINDOW_RE.exec(raw.trim());
  if (!match) {
    diagnostics.push(`rule ${ruleNo}: invalid window "${raw}" (expected HH:MM-HH:MM)`);
    return undefined;
  }
  const sh = Number(match[1]);
  const sm = Number(match[2]);
  const eh = Number(match[3]);
  const em = Number(match[4]);
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) {
    diagnostics.push(`rule ${ruleNo}: invalid window "${raw}" (hours must be 00-23, minutes 00-59)`);
    return undefined;
  }
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start === end) {
    diagnostics.push(`rule ${ruleNo}: invalid window "${raw}" (empty window)`);
    return undefined;
  }
  return { start, end };
}

function parseDays(raw: unknown, ruleNo: number, diagnostics: string[]): Day[] | undefined {
  if (!Array.isArray(raw)) {
    diagnostics.push(`rule ${ruleNo}: days must be an array`);
    return undefined;
  }
  if (raw.length === 0) {
    diagnostics.push(`rule ${ruleNo}: days must not be empty`);
    return undefined;
  }
  const days: Day[] = [];
  let ok = true;
  for (const item of raw) {
    if (typeof item !== "string") {
      diagnostics.push(`rule ${ruleNo}: days must contain strings`);
      ok = false;
      continue;
    }
    const day = parseDay(item);
    if (!day) {
      diagnostics.push(`rule ${ruleNo}: unknown day "${item}"`);
      ok = false;
      continue;
    }
    if (!days.includes(day)) days.push(day);
  }
  return ok ? days : undefined;
}

function parseHolidays(raw: unknown, ruleNo: number, diagnostics: string[]): HolidaysCond | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    diagnostics.push(`rule ${ruleNo}: holidays must be an object`);
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  let ok = true;
  for (const key of Object.keys(obj)) {
    if (!["country", "mode", "dates", "file"].includes(key)) {
      diagnostics.push(`rule ${ruleNo}: unknown holidays key "${key}"`);
      ok = false;
    }
  }
  const country = typeof obj.country === "string" ? obj.country.trim().toUpperCase() : "";
  if (!/^[A-Z]{2}$/.test(country)) {
    diagnostics.push(`rule ${ruleNo}: holidays.country must be a two-letter ISO 3166-1 alpha-2 code`);
    ok = false;
  }
  if (obj.mode !== "include" && obj.mode !== "exclude") {
    diagnostics.push(`rule ${ruleNo}: holidays.mode must be "include" or "exclude"`);
    ok = false;
  }
  let dates: string[] | undefined;
  if (obj.dates !== undefined) {
    if (!Array.isArray(obj.dates)) {
      diagnostics.push(`rule ${ruleNo}: holidays.dates must be an array of YYYY-MM-DD strings`);
      ok = false;
    } else {
      const valid: string[] = [];
      for (const item of obj.dates) {
        if (typeof item !== "string" || !isValidDateString(item)) {
          diagnostics.push(`rule ${ruleNo}: invalid holiday date "${String(item)}"`);
          ok = false;
          continue;
        }
        if (!valid.includes(item)) valid.push(item);
      }
      if (valid.length > 0) dates = valid;
    }
  }
  let file: string | undefined;
  if (obj.file !== undefined) {
    if (typeof obj.file !== "string" || obj.file.trim() === "") {
      diagnostics.push(`rule ${ruleNo}: holidays.file must be a non-empty path`);
      ok = false;
    } else {
      file = obj.file;
    }
  }
  if (!ok) return undefined;
  const mode = obj.mode as HolidaysCond["mode"];
  return { country, mode, ...(dates ? { dates } : {}), ...(file ? { file } : {}) };
}

function parseDateRange(raw: unknown, ruleNo: number, diagnostics: string[]): { from: string; to: string } | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    diagnostics.push(`rule ${ruleNo}: dateRange must be an object`);
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  let ok = true;
  for (const key of Object.keys(obj)) {
    if (!["from", "to"].includes(key)) {
      diagnostics.push(`rule ${ruleNo}: unknown dateRange key "${key}"`);
      ok = false;
    }
  }
  const from = obj.from;
  const to = obj.to;
  if (typeof from !== "string" || !isValidDateString(from)) {
    diagnostics.push(`rule ${ruleNo}: dateRange.from must be a valid YYYY-MM-DD date`);
    ok = false;
  }
  if (typeof to !== "string" || !isValidDateString(to)) {
    diagnostics.push(`rule ${ruleNo}: dateRange.to must be a valid YYYY-MM-DD date`);
    ok = false;
  }
  if (ok && typeof from === "string" && typeof to === "string" && from > to) {
    diagnostics.push(`rule ${ruleNo}: dateRange.from (${from}) is after dateRange.to (${to})`);
    ok = false;
  }
  return ok ? { from: from as string, to: to as string } : undefined;
}

function parseModel(raw: unknown, ruleNo: number, diagnostics: string[]): ModelRef | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    diagnostics.push(`rule ${ruleNo}: model must be an object`);
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  let ok = true;
  for (const key of Object.keys(obj)) {
    if (key === "variant") {
      diagnostics.push(
        `rule ${ruleNo}: model.variant is not supported in this version (the default model cannot carry a variant)`,
      );
      ok = false;
    } else if (!["providerID", "modelID"].includes(key)) {
      diagnostics.push(`rule ${ruleNo}: unknown model key "${key}"`);
      ok = false;
    }
  }
  const providerID = obj.providerID;
  const modelID = obj.modelID;
  if (typeof providerID !== "string" || providerID.trim() === "" || /[/#]/.test(providerID)) {
    diagnostics.push(`rule ${ruleNo}: model.providerID must be a non-empty string without "/" or "#"`);
    ok = false;
  }
  if (typeof modelID !== "string" || modelID.trim() === "") {
    diagnostics.push(`rule ${ruleNo}: model.modelID must be a non-empty string`);
    ok = false;
  }
  if (!ok) return undefined;
  return { providerID: providerID as string, modelID: modelID as string };
}

type WhenResult = { ok: true; when?: When } | { ok: false };

function parseWhen(raw: unknown, ruleNo: number, diagnostics: string[]): WhenResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    diagnostics.push(`rule ${ruleNo}: when must be an object`);
    return { ok: false };
  }
  const obj = raw as Record<string, unknown>;
  const when: {
    tz?: string;
    windows?: MinuteWindow[];
    days?: Day[];
    holidays?: HolidaysCond;
    dateRange?: { from: string; to: string };
  } = {};
  let ok = true;

  for (const key of Object.keys(obj)) {
    if (!["tz", "windows", "days", "holidays", "dateRange"].includes(key)) {
      diagnostics.push(`rule ${ruleNo}: unknown when key "${key}"`);
      ok = false;
    }
  }

  if (obj.tz !== undefined) {
    if (typeof obj.tz !== "string" || !isValidIanaTimeZone(obj.tz)) {
      diagnostics.push(
        `rule ${ruleNo}: invalid tz "${String(obj.tz)}" (use an IANA time zone like "Asia/Shanghai"; offsets like "UTC+5" are not supported)`,
      );
      ok = false;
    } else {
      when.tz = obj.tz;
    }
  }

  if (obj.windows !== undefined) {
    if (!Array.isArray(obj.windows)) {
      diagnostics.push(`rule ${ruleNo}: windows must be an array`);
      ok = false;
    } else if (obj.windows.length === 0) {
      diagnostics.push(`rule ${ruleNo}: windows must not be empty`);
      ok = false;
    } else {
      const windows: MinuteWindow[] = [];
      for (const item of obj.windows) {
        if (typeof item !== "string") {
          diagnostics.push(`rule ${ruleNo}: windows must contain "HH:MM-HH:MM" strings`);
          ok = false;
          continue;
        }
        const window = parseWindow(item, ruleNo, diagnostics);
        if (window) windows.push(window);
        else ok = false;
      }
      if (windows.length > 0) when.windows = windows;
    }
  }

  if (obj.days !== undefined) {
    const days = parseDays(obj.days, ruleNo, diagnostics);
    if (days) when.days = days;
    else ok = false;
  }

  if (obj.holidays !== undefined) {
    const holidays = parseHolidays(obj.holidays, ruleNo, diagnostics);
    if (holidays) when.holidays = holidays;
    else ok = false;
  }

  if (obj.dateRange !== undefined) {
    const range = parseDateRange(obj.dateRange, ruleNo, diagnostics);
    if (range) when.dateRange = range;
    else ok = false;
  }

  if (!ok) return { ok: false };
  return { ok: true, ...(Object.keys(when).length > 0 ? { when } : {}) };
}

/**
 * Parse a schedule from JSONC text.
 * Invalid rules are skipped with a diagnostic; an invalid root yields no rules.
 */
export function parseSchedule(text: string, sourceFile?: string): ParseResult {
  const diagnostics: string[] = [];
  const base = sourceFile ? { sourceFile } : {};
  let raw: unknown;
  try {
    raw = parseJsoncFriendly(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const diagnostic = `invalid JSON in the schedule file: ${message}`;
    diagnostics.push(diagnostic);
    return { schedule: { rules: [], ...base }, diagnostics, error: { code: "invalid-json", message: diagnostic } };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    const message = 'the schedule file must be a JSON object with a "rules" array';
    diagnostics.push(message);
    return { schedule: { rules: [], ...base }, diagnostics, error: { code: "invalid-schedule", message } };
  }
  const root = raw as Record<string, unknown>;
  const unknownRootKeys = Object.keys(root).filter((key) => key !== "rules");
  for (const key of unknownRootKeys) diagnostics.push(`unknown schedule key "${key}"`);
  if (!Array.isArray(root.rules)) {
    const message =
      'the schedule file must contain a "rules" array, e.g. { "rules": [ { "model": { "providerID": "…", "modelID": "…" } } ] }';
    diagnostics.push(message);
    return { schedule: { rules: [], ...base }, diagnostics, error: { code: "invalid-schedule", message } };
  }
  if (unknownRootKeys.length > 0) {
    const message = "the schedule file is ignored because the root has unknown keys";
    diagnostics.push(message);
    return { schedule: { rules: [], ...base }, diagnostics, error: { code: "invalid-schedule", message } };
  }
  const rules: Rule[] = [];
  root.rules.forEach((item, position) => {
    const ruleNo = position + 1;
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      diagnostics.push(`rule ${ruleNo}: rule must be an object`);
      return;
    }
    const obj = item as Record<string, unknown>;
    let hasUnknownKey = false;
    for (const key of Object.keys(obj)) {
      if (!["when", "model"].includes(key)) {
        diagnostics.push(`rule ${ruleNo}: unknown rule key "${key}"`);
        hasUnknownKey = true;
      }
    }
    if (hasUnknownKey) return;
    const model = parseModel(obj.model, ruleNo, diagnostics);
    if (!model) return;
    let when: When | undefined;
    if (obj.when !== undefined) {
      const parsed = parseWhen(obj.when, ruleNo, diagnostics);
      if (!parsed.ok) return;
      when = parsed.when;
    }
    rules.push({ ...(when ? { when } : {}), model, index: ruleNo, ...(sourceFile ? { sourceFile } : {}) });
  });
  return { schedule: { rules, ...base }, diagnostics };
}

/** Parse override dates from a JSONC body: either `["YYYY-MM-DD", ...]` or `{ "YYYY": [...] }`. */
export function parseOverrideDates(text: string): { dates: string[]; diagnostics: string[] } {
  const diagnostics: string[] = [];
  let raw: unknown;
  try {
    raw = parseJsoncFriendly(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.push(`invalid JSON in the holidays file: ${message}`);
    return { dates: [], diagnostics };
  }
  const dates: string[] = [];
  const collect = (items: unknown, expectedYear?: string) => {
    if (!Array.isArray(items)) {
      diagnostics.push("holidays file entries must be arrays of YYYY-MM-DD strings");
      return;
    }
    for (const item of items) {
      if (typeof item === "string" && isValidDateString(item)) {
        if (expectedYear && item.slice(0, 4) !== expectedYear) {
          diagnostics.push(`holiday date "${item}" does not match year "${expectedYear}" in holidays file`);
          continue;
        }
        if (!dates.includes(item)) dates.push(item);
      } else {
        diagnostics.push(`invalid holiday date "${String(item)}" in holidays file`);
      }
    }
  };
  if (Array.isArray(raw)) {
    collect(raw);
  } else if (raw !== null && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!/^\d{4}$/.test(key)) {
        diagnostics.push(`unknown holidays file key "${key}"`);
        continue;
      }
      collect(value, key);
    }
  } else {
    diagnostics.push("holidays file must be an array or an object of arrays");
  }
  return { dates, diagnostics };
}

export type { Schedule };