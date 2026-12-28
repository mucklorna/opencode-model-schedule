/**
 * opencode-model-schedule — GUI window half for OpenCode Desktop. Shows the
 * active slot model, the next boundary, and warnings from the server part.
 */
import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import type { ScheduleStatus } from "../src/status.ts";

// The GUI sandbox cannot import runtime code from ../src at runtime (see
// docs/ARCHITECTURE.md: the GUI import is type-only); keep the hint table in
// sync with `issueHint` in src/status.ts.
const HINTS: Readonly<Record<string, string>> = {
  "file-missing": 'Create the file, or point the plugin option "scheduleFile" at an existing file.',
  "file-unreadable": "Check the file permissions and that the path is a readable file.",
  "invalid-json": "Fix the JSON syntax at the reported position (comments and trailing commas are allowed).",
  "invalid-schedule": 'The root must be an object with a "rules" array; each rule needs model.providerID and model.modelID.',
  "no-valid-rules": "Check the rules and their error messages; the default model stays as configured.",
};
const issueHint = (issue: { readonly code: string }): string | undefined => HINTS[issue.code];

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Layout = ctx.GetService("Layout");
  const changed = ctx.CreateSignal();
  let state: {
    tag: "loading" | "ready" | "error";
    attempt: number;
    status: ScheduleStatus | null;
    error: string;
  } = { tag: "loading", attempt: 0, status: null, error: "" };

  function store(result: { ok: boolean; json?: unknown; error?: string }, attempt: number): void {
    if (state.attempt !== attempt) return;
    const json = (result.json as { output?: unknown } | undefined)?.output;
    state = result.ok && json
      ? { tag: "ready", attempt, status: json as ScheduleStatus, error: "" }
      : { tag: "error", attempt, status: null, error: result.error ?? "Request failed" };
    changed.Fire();
  }

  function fail(error: unknown, attempt: number): void {
    if (state.attempt !== attempt) return;
    state = { tag: "error", attempt, status: null, error: String(error) };
    changed.Fire();
  }

  function fetchStatus(attempt: number): void {
    task.spawn(async () => {
      try {
        const result = await Server.RpcAsync("model-schedule", "status", {});
        store(result, attempt);
      } catch (error) {
        fail(error, attempt);
      }
    });
  }

  function refresh(): void {
    const attempt = state.attempt + 1;
    state = { tag: "loading", attempt, status: state.status, error: "" };
    changed.Fire();
    task.spawn(async () => {
      try {
        const result = await Server.RpcAsync("model-schedule", "refresh", {});
        store(result, attempt);
      } catch (error) {
        fail(error, attempt);
      }
    });
  }

  refresh();

  Server.OnEvent("rpc.model-schedule.updated", { allServers: true }).Connect(() => {
    const attempt = state.attempt + 1;
    state = { ...state, attempt };
    fetchStatus(attempt);
  });

  ctx.AddPanel({
    id: "main",
    title: "Model Schedule",
    render: (view, _props) =>
      view.Memo("panel", `${state.attempt}:${state.tag}`, () => {
        if (state.tag !== "ready" || !state.status) {
          return ui.col({ pad: 16, gap: 8, fill: "bg-base" }, [
            ui.text(state.tag === "error" ? `Status unavailable: ${state.error}` : "Loading…", {
              color: "text-weak",
            }),
            ui.button({ text: "Retry", size: "small", onPress: view.Handler(() => refresh()) }),
          ]);
        }
        const status = state.status;
        const rows = [
          ui.text(
            status.current
              ? `Model: ${status.current.providerID}/${status.current.modelID} (rule ${status.current.ruleIndex})`
              : status.state === "ok"
                ? "Model: default untouched (no matching rule)"
                : "Model: default untouched (no schedule applied)",
            { weight: "semibold" },
          ),
          ui.text(`Rules: ${status.rules}/${status.totalRules} valid`, { color: "text-weak" }),
          ui.text(status.nextBoundary ? `Next boundary: ${status.nextBoundary}` : "Next boundary: none", {
            color: "text-weak",
          }),
        ];
        const errors = status.issues.filter((issue) => issue.level === "error");
        const warnings = status.issues.filter((issue) => issue.level === "warning");
        if (errors.length > 0) {
          for (const issue of errors) {
            rows.push(ui.text(issue.message, { color: "status-danger" }));
            const hint = issueHint(issue);
            if (hint) rows.push(ui.text(hint, { color: "status-warning" }));
          }
        } else if (status.error) {
          rows.push(ui.text(status.error, { color: "status-danger" }));
        }
        if (status.lastGoodKept) {
          rows.push(ui.text("The last valid schedule is still active.", { color: "status-warning" }));
        }
        const warningTexts = warnings.length > 0 ? warnings.map((issue) => issue.message) : status.warnings;
        for (const warning of warningTexts) {
          rows.push(ui.text(warning, { color: "status-warning" }));
        }
        rows.push(ui.text(`Schedule: ${status.scheduleFile}`, { color: "text-weak" }));
        rows.push(ui.button({ text: "Refresh", size: "small", onPress: view.Handler(() => refresh()) }));
        return ui.col({ pad: 16, gap: 8, fill: "bg-base" }, rows);
      }),
  });

  ctx.AddCommand({
    id: "toggle",
    title: "Model Schedule: toggle panel",
    bind: "mod+alt+s",
    slash: { name: "schedule" },
    run: () => Layout.TogglePanel("main"),
  });
});