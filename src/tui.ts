/**
 * model-schedule — TUI part. Shows the current slot model and next boundary via
 * `/schedule`, and surfaces warnings as toasts. Uses the RPC of the server part.
 */
import { Plugin } from "@opencode/plugin/tui";
import { ModelSchedule } from "./rpc.ts";
import { issueHint, type ScheduleStatus } from "./status.ts";

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const failure = error as { _tag?: unknown; type?: unknown; message?: unknown };
    const parts: string[] = [];
    if (typeof failure.type === "string") parts.push(failure.type);
    else if (typeof failure._tag === "string") parts.push(failure._tag);
    if (typeof failure.message === "string") parts.push(failure.message);
    if (parts.length > 0) return parts.join(": ");
    try {
      return JSON.stringify(error);
    } catch {
      return "[unserializable error]";
    }
  }
  return String(error);
}

/** Format a status as a short multi-line human-readable summary. */
export function statusLines(status: ScheduleStatus): string[] {
  const lines: string[] = [];
  const errors = status.issues.filter((issue) => issue.level === "error");
  const warnings = status.issues.filter((issue) => issue.level === "warning");
  if (errors.length > 0) {
    for (const issue of errors) {
      lines.push(`Error: ${issue.message}`);
      const hint = issueHint(issue);
      if (hint) lines.push(`  Hint: ${hint}`);
      if (issue.path && issue.path !== status.scheduleFile) lines.push(`  File: ${issue.path}`);
    }
  } else if (status.error) {
    lines.push(`Error: ${status.error}`);
  }
  if (status.lastGoodKept) lines.push("Note: Last valid schedule is still active.");
  if (status.current) {
    lines.push(`Model: ${status.current.providerID}/${status.current.modelID} (rule ${status.current.ruleIndex})`);
  } else if (status.state === "ok") {
    lines.push("Model: default unchanged (no rule matches right now)");
  } else {
    lines.push("Model: default unchanged (no schedule applied)");
  }
  lines.push(status.totalRules === 0 ? "Rules: none" : `Rules: ${status.rules} of ${status.totalRules} valid`);
  lines.push(status.nextBoundary ? `Next change: ${status.nextBoundary}` : "Next change: none");
  if (status.schedule.length > 0) {
    lines.push("Schedule:");
    for (const rule of status.schedule) {
      const active = rule.active ? "  (active)" : "";
      lines.push(`  Rule ${rule.index}: ${rule.when} → ${rule.providerID}/${rule.modelID}${active}`);
    }
  }
  const warningTexts = warnings.length > 0 ? warnings.map((issue) => issue.message) : status.warnings;
  if (warningTexts.length > 0) {
    lines.push("Warnings:");
    for (const warning of warningTexts) lines.push(`  - ${warning}`);
  }
  lines.push(`Schedule file: ${status.scheduleFile}`);
  return lines;
}

export default Plugin.define({
  id: "model-schedule.tui",
  async setup(context) {
    const client = context.client.rpc(ModelSchedule);
    const location = context.location?.directory;
    const shownWarnings = new Set<string>();

    const unsubscribe = client.events?.on?.("updated", (event) => {
      if (location && event.location?.directory && event.location.directory !== location) return;
      const data = event.data as unknown as ScheduleStatus;
      for (const warning of [...shownWarnings]) {
        if (!data.warnings.includes(warning)) shownWarnings.delete(warning);
      }
      const fresh = data.warnings.filter((warning) => !shownWarnings.has(warning));
      for (const problem of fresh) shownWarnings.add(problem);
      for (const problem of fresh.slice(0, 2)) {
        context.ui.toast.show({ message: `model-schedule: ${problem}`, variant: "warning" });
      }
    });

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "model-schedule.status",
          title: "Model Schedule: show status",
          group: "Model Schedule",
          palette: true,
          slash: { name: "schedule", aliases: ["ms"] },
          enabled: () => true,
          run: async () => {
            try {
              const status = (await client.status?.({})) as unknown as ScheduleStatus | undefined;
              if (!status) {
                await context.ui.dialog.alert({
                  title: "Model Schedule",
                  message: "Status unavailable: the model-schedule server part is not active.",
                });
                return;
              }
              await context.ui.dialog.alert({ title: "Model Schedule", message: statusLines(status).join("\n") });
            } catch (error) {
              await context.ui.dialog.alert({
                title: "Model Schedule",
                message: `Status unavailable: ${describeError(error)}`,
              });
            }
          },
        },
      ],
      bindings: ["model-schedule.status"],
    }));

    return () => {
      unsubscribe?.();
    };
  },
});