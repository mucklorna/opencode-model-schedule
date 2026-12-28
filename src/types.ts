/** Day of week names accepted in `when.days`. */
export type Day = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

const DAY_LOOKUP: Readonly<Record<string, Day>> = {
  Mon: "Mon",
  Tue: "Tue",
  Wed: "Wed",
  Thu: "Thu",
  Fri: "Fri",
  Sat: "Sat",
  Sun: "Sun",
};

/** A time-of-day window in minutes. `end` can be <= `start` for windows crossing midnight. */
export interface MinuteWindow {
  readonly start: number;
  readonly end: number;
}

/** Parsed and normalized holidays condition. */
export interface HolidaysCond {
  readonly country: string;
  readonly mode: "include" | "exclude";
  readonly dates?: readonly string[];
  readonly file?: string;
}

/** Parsed and normalized `when` condition. */
export interface When {
  readonly tz?: string;
  readonly windows?: readonly MinuteWindow[];
  readonly days?: readonly Day[];
  readonly holidays?: HolidaysCond;
  readonly dateRange?: { readonly from: string; readonly to: string };
}

/** A model reference as written in the schedule. */
export interface ModelRef {
  readonly providerID: string;
  readonly modelID: string;
}

/** A parsed rule. `when` omitted means "always matches". */
export interface Rule {
  readonly when?: When;
  readonly model: ModelRef;
  /** 1-based position in the source file, for diagnostics. */
  readonly index: number;
  /** Path of the schedule file that defined this rule, when known. */
  readonly sourceFile?: string;
}

/** A parsed schedule. */
export interface Schedule {
  readonly rules: readonly Rule[];
  /** Absolute path of the schedule file, when known. Used to resolve `holidays.file`. */
  readonly sourceFile?: string;
}

/** A fatal parse problem: the file cannot produce rules at all. */
export interface ParseError {
  /** `invalid-json` — syntax error; `invalid-schedule` — valid JSON with a wrong shape. */
  readonly code: "invalid-json" | "invalid-schedule";
  readonly message: string;
}

/** Result of parsing a schedule text. */
export interface ParseResult {
  schedule: Schedule;
  diagnostics: string[];
  /** Present when the file cannot produce any rules (syntax or root shape). */
  error?: ParseError;
}



/** Normalize an `Intl.DateTimeFormat` weekday string ("Mon", "Sun") to a `Day`. */
export function weekdayFromIntl(short: string): Day | undefined {
  return DAY_LOOKUP[short];
}

/** Normalize `Mon`-style weekday (exactly three letters), case-insensitively. */
export function parseDay(raw: string): Day | undefined {
  const trimmed = raw.trim();
  if (!/^[A-Za-z]{3}$/.test(trimmed)) return undefined;
  const normalized = trimmed[0]!.toUpperCase() + trimmed.slice(1).toLowerCase();
  return DAY_LOOKUP[normalized];
}

export function isValidDateString(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function isValidIanaTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}