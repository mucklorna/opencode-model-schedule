import { join } from "node:path";
import { homedir } from "node:os";

/** Normalized plugin options from the `opencode.json(c)` entry. */
export interface ResolvedOptions {
  readonly scheduleFile: string;
  readonly intervalMinutes: number;
}

export const DEFAULT_INTERVAL_MINUTES = 15;
export const SCHEDULE_FILE_NAME = "model-schedule.jsonc";

/** OpenCode config directory, honoring `XDG_CONFIG_HOME` like env-loader. */
export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && xdg.trim() !== "") return join(xdg, "opencode");
  return join(home, ".config", "opencode");
}

export function defaultScheduleFile(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(resolveConfigDir(env, home), SCHEDULE_FILE_NAME);
}

/** Expand a leading `~` in a configured path. */
export function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
  return path;
}

/**
 * Validate the raw options object. Anything that is not the exact expected shape
 * falls back to the documented default and reports a diagnostic.
 */
export function normalizeOptions(
  raw: Record<string, unknown> | undefined,
  diagnostics: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): ResolvedOptions {
  let scheduleFile = defaultScheduleFile(env, home);
  let intervalMinutes = DEFAULT_INTERVAL_MINUTES;
  if (raw !== undefined && raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of Object.keys(raw)) {
      if (!["scheduleFile", "intervalMinutes"].includes(key)) {
        diagnostics.push(`unknown option "${key}"`);
      }
    }
    if (raw.scheduleFile !== undefined) {
      if (typeof raw.scheduleFile === "string" && raw.scheduleFile.trim() !== "") {
        scheduleFile = expandHome(raw.scheduleFile.trim(), home);
      } else {
        diagnostics.push(`option scheduleFile must be a non-empty string (got ${String(raw.scheduleFile)})`);
      }
    }
    if (raw.intervalMinutes !== undefined) {
      if (typeof raw.intervalMinutes === "number" && Number.isFinite(raw.intervalMinutes) && raw.intervalMinutes >= 1) {
        intervalMinutes = raw.intervalMinutes;
      } else {
        diagnostics.push(`option intervalMinutes must be a number >= 1 (got ${String(raw.intervalMinutes)})`);
      }
    }
  } else if (raw !== undefined && raw !== null) {
    diagnostics.push("plugin options must be an object");
  }
  return { scheduleFile, intervalMinutes };
}