/**
 * Shared status types of the model-schedule plugin. Pure: no OpenCode imports, so
 * both the RPC contract and the GUI half can import them without pulling the
 * server or Effect type graph into the GUI typecheck.
 */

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
  /** Deduplicated warnings currently in force. */
  readonly warnings: string[];
  /** Last blocking problem: missing file, parse error, nothing valid. */
  readonly error: string | null;
  readonly updatedAt: string;
}