/**
 * opencode-model-schedule — GUI window half for OpenCode Desktop. Shows the
 * active schedule model, the next change, and actionable status hints.
 */
import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import type { ScheduleStatus } from "../src/status.ts";

// The GUI sandbox cannot import runtime code from ../src at runtime (see
// docs/ARCHITECTURE.md: the GUI import is type-only); keep the hint table in
// sync with `issueHint` in src/status.ts.
const HINTS: Readonly<Record<string, string>> = {
  "file-missing": 'Create the file, or set the "scheduleFile" option to an existing file, then refresh.',
  "file-unreadable": "Check the file permissions and that the path is a readable file, then refresh.",
  "invalid-json": "Fix the JSON syntax at the reported position, then refresh. Comments and trailing commas are allowed.",
  "invalid-schedule": 'Use a JSON object with a top-level "rules" array; each rule needs model.providerID and model.modelID.',
  "no-valid-rules": "Fix the error messages under Warnings, then refresh. The default model stays as configured.",
  "refresh-failed": "Check the server log for details, then refresh.",
};
const issueHint = (issue: { readonly code: string }): string | undefined => HINTS[issue.code];

const TITLE = Object.freeze({ size: 15, weight: "semibold", color: "text-strong" } as const);
const MUTED = Object.freeze({ size: 12, color: "text-weak" } as const);
const LABEL = Object.freeze({ size: 11, color: "text-weaker" } as const);
const MONO = Object.freeze({ size: 12, color: "text-weak", mono: true, selectable: true } as const);

type BadgeVariant = "neutral" | "accent" | "subtle" | "warning" | "danger" | "success";

function statusBadge(status: ScheduleStatus): { readonly text: string; readonly variant: BadgeVariant; readonly icon: string } {
  if (status.lastGoodKept) return { text: "Last valid schedule active", variant: "warning", icon: "warning" };
  const first = status.issues.find((issue) => issue.level === "error");
  if (first) {
    return first.code === "file-missing"
      ? { text: "Setup needed", variant: "accent", icon: "file-document" }
      : { text: "Needs attention", variant: "danger", icon: "circle-x" };
  }
  if (status.current) return { text: "Active", variant: "success", icon: "circle-check" };
  return { text: "Idle", variant: "neutral", icon: "clock" };
}

function formatBoundary(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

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
          const failed = state.tag === "error";
          return ui.col({ pad: 20, gap: 10, fill: "bg-base" }, [
            failed
              ? ui.row({ gap: 8, align: "center" }, [
                  ui.icon("circle-x", { size: 16, color: "status-danger" }),
                  ui.text(`Status unavailable: ${state.error}`, { size: 13, color: "status-danger" }),
                ])
              : ui.shimmer("Loading schedule status…", { size: 13, color: "text-weak" }),
            ui.button({
              text: failed ? "Retry" : "Refresh",
              icon: "refresh",
              variant: "outline",
              size: "small",
              onPress: view.Handler(() => refresh()),
            }),
          ]);
        }
        const status = state.status;
        const errors = status.issues.filter((issue) => issue.level === "error");
        const warnings = status.issues.filter((issue) => issue.level === "warning");
        const badge = statusBadge(status);
        const rows: UiNode[] = [ui.badge({ text: badge.text, variant: badge.variant, icon: badge.icon })];

        if (errors.length > 0) {
          for (const issue of errors) {
            const setup = issue.code === "file-missing";
            const hint = issueHint(issue);
            rows.push(
              ui.col(
                {
                  pad: 12,
                  gap: 6,
                  radius: 8,
                  fill: setup ? "surface-1" : "status-danger-bg",
                  border: setup ? "border-weak" : "status-danger",
                  borderWidth: 1,
                },
                [
                  ui.row({ gap: 8, align: "center" }, [
                    ui.icon(setup ? "file-document" : "circle-x", {
                      size: 16,
                      color: setup ? "icon-weak" : "status-danger",
                    }),
                    ui.text(issue.message, {
                      size: 13,
                      weight: "semibold",
                      color: setup ? "text-strong" : "status-danger",
                    }),
                  ]),
                  hint ? ui.text(hint, { size: 12, color: "text-base" }) : null,
                  issue.path && issue.path !== status.scheduleFile ? ui.text(issue.path, MONO) : null,
                ],
              ),
            );
          }
        } else if (status.error) {
          rows.push(
            ui.col(
              { pad: 12, gap: 6, radius: 8, fill: "status-danger-bg", border: "status-danger", borderWidth: 1 },
              [
                ui.row({ gap: 8, align: "center" }, [
                  ui.icon("circle-x", { size: 16, color: "status-danger" }),
                  ui.text(status.error, { size: 13, weight: "semibold", color: "status-danger" }),
                ]),
              ],
            ),
          );
        }

        const detail = status.current
          ? null
          : status.state === "ok"
            ? "No rule matches right now"
            : "No schedule applied";
        const rulesText = status.totalRules === 0 ? "No rules loaded" : `${status.rules} of ${status.totalRules} rules valid`;
        const nextText = status.nextBoundary
          ? `Next change ${formatBoundary(status.nextBoundary)}`
          : "No upcoming change";
        rows.push(
          ui.col({ gap: 4 }, [
            ui.row({ gap: 8, align: "center", wrap: true }, [
              ui.icon("models", { size: 18, color: "icon-weak" }),
              ui.text(
                status.current
                  ? `${status.current.providerID}/${status.current.modelID}`
                  : "Default model unchanged",
                TITLE,
              ),
              status.current ? ui.badge({ text: `Rule ${status.current.ruleIndex}`, variant: "subtle" }) : null,
            ]),
            detail ? ui.text(detail, MUTED) : null,
            ui.row({ gap: 8, align: "center", wrap: true }, [
              ui.text(rulesText, MUTED),
              ui.text("·", LABEL),
              ui.text(nextText, { ...MUTED, help: status.nextBoundary ?? undefined }),
            ]),
          ]),
        );

        if (status.schedule.length > 0) {
          rows.push(
            ui.col({ gap: 5 }, [
              ui.text("SCHEDULE", LABEL),
              ...status.schedule.map((rule) =>
                ui.row({ gap: 8, align: "center", wrap: true }, [
                  ui.badge({ text: `Rule ${rule.index}`, variant: rule.active ? "accent" : "subtle" }),
                  ui.text(rule.when, { size: 12, color: rule.active ? "text-base" : "text-weak" }),
                  ui.text("→", { size: 12, color: "text-weaker" }),
                  ui.text(`${rule.providerID}/${rule.modelID}`, {
                    size: 12,
                    mono: true,
                    color: rule.active ? "text-strong" : "text-weak",
                    weight: rule.active ? "semibold" : "regular",
                  }),
                ]),
              ),
            ]),
          );
        }

        const warningTexts = warnings.length > 0 ? warnings.map((issue) => issue.message) : status.warnings;
        if (warningTexts.length > 0) {
          rows.push(
            ui.col({ gap: 4 }, [
              ui.text("WARNINGS", LABEL),
              ...warningTexts.map((warning) =>
                ui.row({ gap: 6, align: "start" }, [
                  ui.icon("warning", { size: 14, color: "status-warning" }),
                  ui.text(warning, { size: 12, color: "status-warning" }),
                ]),
              ),
            ]),
          );
        }

        rows.push(ui.divider({ color: "border-weak" }));
        rows.push(
          ui.col({ gap: 4 }, [
            ui.text("Schedule file", LABEL),
            ui.text(status.scheduleFile, MONO),
          ]),
        );
        rows.push(
          ui.button({
            text: "Refresh",
            icon: "refresh",
            variant: "outline",
            size: "small",
            onPress: view.Handler(() => refresh()),
          }),
        );
        return ui.col({ pad: 20, gap: 12, fill: "bg-base" }, rows);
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
