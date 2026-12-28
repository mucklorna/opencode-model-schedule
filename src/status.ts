/** Shared status types of the model-schedule plugin. Pure: no OpenCode imports, so
 * both the RPC contract and the GUI half can import them without pulling the
 * server or Effect type graph into the GUI typecheck.
 */

/** A human-readable diagnostic with a stable kind for UIs. */
export interface StatusIssue {
  /** `error` blocks the schedule, `warning` is informational. */
  readonly level: "error" | "warning";
  /** Stable machine-readable code: `file-missing`, `file-unreadable`, `invalid-json`, `invalid-schedule`, `no-valid-rules`, `invalid-holidays-file`, `refresh-failed`. */
  readonly code: string;
  /** Short human-friendly message (no engine jargon). */
  readonly message: string;
  /** Optional path or rule number the message refers to. */
  readonly path?: string;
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
      return 'Create the file, or point the plugin option "scheduleFile" at an existing file.';
    case "file-unreadable":
      return "Check the file permissions and that the path is a readable file.";
    case "invalid-json":
      return "Fix the JSON syntax at the reported position (comments and trailing commas are allowed).";
    case "invalid-schedule":
      return 'The root must be an object with a "rules" array; each rule needs model.providerID and model.modelID.';
    case "no-valid-rules":
      return "Check the rules and their error messages; the default model stays as configured.";
    default:
      return undefined;
  }
}