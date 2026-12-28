import { describe, expect, test } from "bun:test";
import { defineModelSchedule } from "../src/index.ts";
import tuiPlugin, { describeError, statusLines } from "../src/tui.ts";
import type { ScheduleStatus } from "../src/status.ts";

const sampleStatus: ScheduleStatus = {
  scheduleFile: "/tmp/model-schedule.jsonc",
  current: { providerID: "Acme", modelID: "peak", ruleIndex: 1 },
  nextBoundary: "2026-01-06T04:00:00.000Z",
  rules: 2,
  totalRules: 2,
  schedule: [
    { index: 1, when: "Mon–Fri 01:00–04:00 (UTC)", providerID: "Acme", modelID: "peak", active: true },
    { index: 2, when: "Always", providerID: "Acme", modelID: "fallback", active: false },
  ],
  warnings: [],
  error: null,
  issues: [],
  state: "ok",
  lastGoodKept: false,
  updatedAt: "2026-01-06T02:00:00.000Z",
};

function fakeTuiCtx(status: ScheduleStatus | undefined, options: { fail?: boolean } = {}) {
  const state = {
    toasts: [] as Array<{ message: string; variant?: string }>,
    alerts: [] as Array<{ title: string; message: string }>,
    commands: [] as Array<{ id: string; run: () => Promise<void>; slash?: { name: string } }>,
    layers: 0,
    unsubscribed: 0,
    listener: undefined as ((event: { location?: { directory?: string }; data: unknown }) => void) | undefined,
  };
  const rpc = {
    status: async () => {
      if (options.fail) throw new Error("server down");
      return status;
    },
    events: { on: () => () => {} },
  };
  const context = {
    location: { directory: "/tmp/project" },
    client: { rpc: () => rpc },
    ui: {
      toast: { show: (options: { message: string; variant?: string }) => state.toasts.push(options) },
      dialog: { alert: async (input: { title: string; message: string }) => void state.alerts.push(input) },
    },
    keymap: {
      layer: (factory: () => { commands: Array<{ id: string; run: () => Promise<void>; slash?: { name: string } }> }) => {
        state.layers++;
        const layer = factory();
        for (const command of layer.commands) state.commands.push(command);
      },
    },
  };
  return { context, state, rpc };
}

describe("tui part", () => {
  test("registers the /schedule command and prints the status lines on run", async () => {
    const { context, state } = fakeTuiCtx(sampleStatus);
    const cleanup = await tuiPlugin.setup(context as never);
    expect(tuiPlugin.id).toBe("model-schedule.tui");
    expect(state.layers).toBe(1);
    const command = state.commands[0]!;
    expect(command.id).toBe("model-schedule.status");
    expect(command.slash?.name).toBe("schedule");
    await command.run();
    expect(state.alerts).toHaveLength(1);
    expect(state.alerts[0]!.title).toBe("Model Schedule");
    expect(state.alerts[0]!.message).toContain("Acme/peak");
    await cleanup?.();
  });

  test("reports an error dialog when the status call fails", async () => {
    const { context, state } = fakeTuiCtx(sampleStatus, { fail: true });
    const cleanup = await tuiPlugin.setup(context as never);
    await state.commands[0]!.run();
    expect(state.alerts[0]!.message).toContain("server down");
    await cleanup?.();
  });

  test("reports unavailable when the server part is not active", async () => {
    const { context, state } = fakeTuiCtx(undefined);
    const cleanup = await tuiPlugin.setup(context as never);
    await state.commands[0]!.run();
    expect(state.alerts[0]!.message).toContain("server part is not active");
    await cleanup?.();
  });

  test("describeError renders failure objects and scalars", async () => {
    const { context, state } = fakeTuiCtx(sampleStatus);
    const original = context.client.rpc;
    context.client.rpc = () =>
      ({
        status: async () => {
          throw { type: "rpc.unavailable", message: "gone" };
        },
      }) as never;
    const cleanup = await tuiPlugin.setup(context as never);
    await state.commands[0]!.run();
    expect(state.alerts[0]!.message).toContain("rpc.unavailable: gone");
    await cleanup?.();
    context.client.rpc = original;
  });

  test("describeError renders Error, failure objects, JSON and scalars", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError({ type: "rpc.unavailable", message: "gone" })).toBe("rpc.unavailable: gone");
    expect(describeError({ _tag: "Fail" })).toBe("Fail");
    expect(describeError({ a: 1 })).toBe('{"a":1}');
    expect(describeError("plain")).toBe("plain");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeError(circular)).toBe("[unserializable error]");
  });

  test("event listener shows warning toasts for the same location only", async () => {
    const { context, state } = fakeTuiCtx(sampleStatus);
    let listener: ((event: { location?: { directory?: string }; data: unknown }) => void) | undefined;
    const baseRpc = context.client.rpc;
    context.client.rpc = () =>
      Object.assign({}, baseRpc(undefined as never), {
        events: {
          on: (_name: string, callback: (event: { location?: { directory?: string }; data: unknown }) => void) => {
            listener = callback;
            return () => {
              state.unsubscribed++;
            };
          },
        },
      }) as never;
    const cleanup = await tuiPlugin.setup(context as never);
    expect(listener).toBeDefined();
    listener!({ location: { directory: "/elsewhere" }, data: { warnings: ["other location"] } });
    expect(state.toasts).toHaveLength(0);
    listener!({
      location: { directory: "/tmp/project" },
      data: { ...sampleStatus, warnings: ["w1", "w2", "w3"] },
    });
    expect(state.toasts).toHaveLength(2);
    expect(state.toasts[0]!.message).toContain("model-schedule: w1");
    expect(state.toasts[0]!.variant).toBe("warning");
    // Repeating the same warnings on the next event does not toast again
    listener!({ location: { directory: "/tmp/project" }, data: { ...sampleStatus, warnings: ["w1", "w2", "w3"] } });
    expect(state.toasts).toHaveLength(2);
    // A warning that cleared and came back is shown again
    listener!({ location: { directory: "/tmp/project" }, data: { ...sampleStatus, warnings: [] } });
    listener!({ location: { directory: "/tmp/project" }, data: { ...sampleStatus, warnings: ["w1"] } });
    expect(state.toasts).toHaveLength(3);
    await cleanup?.();
    expect(state.unsubscribed).toBe(1);
  });

  test("statusLines handles the null model and missing boundary", () => {
    const lines = statusLines({
      ...sampleStatus,
      current: null,
      nextBoundary: null,
      error: "boom",
      warnings: ["w"],
      issues: [{ level: "warning", code: "warning", message: "w" }],
    }).join("\n");
    expect(lines).toContain("default unchanged");
    expect(lines).toContain("Next change: none");
    expect(lines).toContain("Error: boom");
    expect(lines).toContain("Warnings:\n  - w");
    expect(lines).toContain("Schedule:\n  Rule 1: Mon–Fri 01:00–04:00 (UTC) → Acme/peak  (active)\n  Rule 2: Always → Acme/fallback");
  });

  test("package exports rpc, tui and gui-experimental", async () => {
    const pkg = (await import("../package.json")) as { exports: Record<string, string> };
    expect(pkg.exports["./rpc"]).toBe("./src/rpc.ts");
    expect(pkg.exports["./tui"]).toBe("./src/tui.ts");
    expect(pkg.exports["./gui-experimental"]).toBe("./gui/plugin.toml");
  });

  test("default export of the server part is still a plugin", () => {
    const plugin = defineModelSchedule();
    expect(plugin.id).toBe("model-schedule");
  });
});