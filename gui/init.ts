/**
 * opencode-model-schedule — GUI window half for OpenCode Desktop. Shows the
 * active slot model, the next boundary, and warnings from the server part.
 */
import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import type { ScheduleStatus } from "../src/status.ts";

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
              : "Model: default untouched",
            { weight: "semibold" },
          ),
          ui.text(`Rules: ${status.rules}/${status.totalRules} valid`, { color: "text-weak" }),
          ui.text(status.nextBoundary ? `Next boundary: ${status.nextBoundary}` : "Next boundary: none", {
            color: "text-weak",
          }),
        ];
        if (status.error) rows.push(ui.text(`Error: ${status.error}`, { color: "status-danger" }));
        if (status.warnings.length > 0) {
          for (const warning of status.warnings) {
            rows.push(ui.text(`Warning: ${warning}`, { color: "status-danger" }));
          }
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