/** Shared status types of the model-schedule plugin. Pure: no OpenCode imports, so
 * both the RPC contract and the GUI half can import them without pulling the
 * server or Effect type graph into the GUI typecheck.
 */

/** A human-readable diagnostic with a stable kind for UIs. */
export interface StatusIssue {
  /** `error` blocks the schedule, `warning` is informational. */
  readonly level: "error" | "warning";
  /** Stable machine-readable code: `file-missing`, `file-unreadable`, `invalid-json`, `invalid-schedule`, `no-valid-rules`, `refresh-failed`, or `warning` for non-blocking notes. */
  readonly code: string;
  /** Short human-friendly message (no engine jargon). */
  readonly message: string;
  /** Optional path or rule number the message refers to. */
  readonly path?: string;
}

/** A valid rule described for humans. */
export interface ScheduleRuleSummary {
  /** 1-based position in the schedule file. */
  readonly index: number;
  /** Human-readable condition, e.g. `Mon–Fri 01:00–04:00 (UTC)`, or `Always`. */
  readonly when: string;
  readonly providerID: string;
  readonly modelID: string;
  /** True for the rule that currently selects the model. */
  readonly active: boolean;
}

/** Current routing status, safe to show in TUI/GUI: ids and diagnostics only. */
export interface ScheduleStatus {
  readonly scheduleFile: string;
  readonly current: {
    readonly providerID: string;
    readonly modelID: string;
    readonly ruleIndex: number;
  } | null;
  /** ISO timestamp of the next slot boundary, or `null` when there is none. */
  readonly nextBoundary: string | null;
  /** Valid rules after model validation. */
  readonly rules: number;
  /** Rules declared in the schedule file. */
  readonly totalRules: number;
  /** Valid rules in file order, with human-readable conditions. */
  readonly schedule: ScheduleRuleSummary[];
  /** Deduplicated warnings currently in force (never repeats the error). */
  readonly warnings: string[];
  /** The single blocking problem as a human-friendly sentence, if any. */
  readonly error: string | null;
  /** Structured problem list for UI rendering: errors first, then warnings. */
  readonly issues: StatusIssue[];
  /** Schedule source state: `ok` when a schedule is in effect, `missing` or `invalid` otherwise. */
  readonly state: "ok" | "missing" | "invalid";
  /** True when a broken or missing file is ignored and the last valid schedule stays active. */
  readonly lastGoodKept: boolean;
  readonly updatedAt: string;
}

/** A short suggestion for fixing an issue, shown next to it in the UI. */
export function issueHint(issue: StatusIssue): string | undefined {
  switch (issue.code) {
    case "file-missing":
      return 'Create the file, or set the "scheduleFile" option to an existing file, then refresh.';
    case "file-unreadable":
      return "Check the file permissions and that the path is a readable file, then refresh.";
    case "invalid-json":
      return "Fix the JSON syntax at the reported position, then refresh. Comments and trailing commas are allowed.";
    case "invalid-schedule":
      return 'Use a JSON object with a top-level "rules" array; each rule needs model.providerID and model.modelID.';
    case "no-valid-rules":
      return "Fix the error messages under Warnings, then refresh. The default model stays as configured.";
    case "refresh-failed":
      return "Check the server log for details, then refresh.";
    default:
      return undefined;
  }
}