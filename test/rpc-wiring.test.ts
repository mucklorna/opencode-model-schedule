import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineModelSchedule } from "../src/index.ts";
import { ModelSchedule } from "../src/rpc.ts";
import { statusLines } from "../src/tui.ts";
import type { ScheduleStatus } from "../src/status.ts";

type AnyRecord = Record<string, unknown>;

function fakeScheduleCtx(options: AnyRecord, scheduleText: string) {
  const dir = mkdtempSync(join(tmpdir(), "model-schedule-rpc-"));
  const scheduleFile = join(dir, "model-schedule.jsonc");
  writeFileSync(scheduleFile, scheduleText);
  let current: { providerID: string; modelID: string } | undefined;
  let cb: ((editor: { default: { get(): typeof current; set(p: string, m: string): void } }) => void) | undefined;
  const state = {
    shown: [] as ScheduleStatus[],
    rpc: undefined as { status: () => Promise<unknown>; refresh: () => Promise<unknown> } | undefined,
    disposed: 0,
    rpcDisposed: 0,
    registrations: 0,
    reloads: 0,
  };
  const ctx = {
    options: { scheduleFile, ...options },
    provider: { list: async () => ({ data: [{ id: "Acme" }] }) },
    model: {
      list: async () => ({
        data: [
          { id: "Acme/peak", modelID: "peak", providerID: "Acme", enabled: true },
          { id: "Acme/fallback", modelID: "fallback", providerID: "Acme", enabled: true },
        ],
      }),
      reload: async () => {
        state.reloads++;
        cb?.({ default: { get: () => current, set: (p: string, m: string) => (current = { providerID: p, modelID: m }) } });
      },
      transform: async (callback: NonNullable<typeof cb>) => {
        cb = callback;
        return {
          dispose: async () => {
            state.disposed++;
          },
        };
      },
    },
    rpc: {
      register: async (_definition: unknown, impl: NonNullable<typeof state.rpc>) => {
        state.registrations++;
        state.rpc = impl;
        return {
          events: {
            emit: async (_name: string, data: unknown) => {
              state.shown.push(data as ScheduleStatus);
            },
          },
          dispose: async () => {
            state.rpcDisposed++;
          },
        };
      },
    },
  };
  return { ctx, state, dir, scheduleFile };
}

const peakSchedule = JSON.stringify({
  rules: [
    { when: { tz: "UTC", windows: ["01:00-04:00"] }, model: { providerID: "Acme", modelID: "peak" } },
    { model: { providerID: "Acme", modelID: "fallback" } },
  ],
});

const deps = (dir: string) => ({
  env: {},
  home: dir,
  cacheDir: join(dir, "cache"),
  now: () => new Date("2026-01-06T02:00:00Z"),
  localTz: "UTC",
  warn: () => {},
  watch: () => ({ close: () => {} }),
  timers: { setTimer: () => () => {}, setInterval: () => () => {} },
  fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
});

describe("rpc contract and wiring", () => {
  test("ModelSchedule rpc definition advertises status, refresh and updated", () => {
    expect(ModelSchedule.id).toBe("model-schedule");
    expect(Object.keys(ModelSchedule.methods).sort()).toEqual(["refresh", "status"]);
    expect(Object.keys(ModelSchedule.events)).toEqual(["updated"]);
  });

  test("setup registers rpc, reports status and emits updates", async () => {
    const { ctx, state, dir } = fakeScheduleCtx({}, peakSchedule);
    try {
      const plugin = defineModelSchedule(deps(dir));
      const cleanup = await plugin.setup(ctx as never);
      expect(state.registrations).toBe(1);
      const status = (await state.rpc!.status()) as ScheduleStatus;
      expect(status.current).toEqual({ providerID: "Acme", modelID: "peak", ruleIndex: 1 });
      expect(status.rules).toBe(2);
      expect(status.totalRules).toBe(2);
      expect(status.schedule).toEqual([
        { index: 1, when: "Daily 01:00–04:00 (UTC)", providerID: "Acme", modelID: "peak", active: true },
        { index: 2, when: "Always", providerID: "Acme", modelID: "fallback", active: false },
      ]);
      expect(status.nextBoundary).toBe("2026-01-06T04:00:00.000Z");
      expect(status.error).toBeNull();
      const refreshed = (await state.rpc!.refresh()) as ScheduleStatus;
      expect(refreshed.current?.modelID).toBe("peak");
      const start = Date.now();
      while (state.shown.length === 0 && Date.now() - start < 1000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(state.shown.length).toBeGreaterThanOrEqual(1);
      expect(state.shown.at(-1)?.current?.modelID).toBe("peak");
      await cleanup?.();
      expect(state.rpcDisposed).toBe(1);
      expect(state.disposed).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("status reports a missing schedule file as error without a model", async () => {
    const { ctx, state, dir, scheduleFile } = fakeScheduleCtx({}, peakSchedule);
    try {
      rmSync(scheduleFile);
      const plugin = defineModelSchedule(deps(dir));
      const cleanup = await plugin.setup(ctx as never);
      const status = (await state.rpc!.status()) as ScheduleStatus;
      expect(status.current).toBeNull();
      expect(status.error).toContain("Schedule file not found");
      expect(status.warnings).toEqual([]);
      expect(status.issues[0]).toMatchObject({ level: "error", code: "file-missing" });
      expect(status.state).toBe("missing");
      expect(status.lastGoodKept).toBe(false);
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("status error when the schedule parses but no rule is valid", async () => {
    const bad = JSON.stringify({ rules: [{ when: { tz: "UTC" }, model: { providerID: "Acme", modelID: "peak", variant: "low" } }] });
    const { ctx, state, dir } = fakeScheduleCtx({}, bad);
    try {
      const plugin = defineModelSchedule(deps(dir));
      const cleanup = await plugin.setup(ctx as never);
      const status = (await state.rpc!.status()) as ScheduleStatus;
      expect(status.current).toBeNull();
      expect(status.totalRules).toBe(0);
      expect(status.rules).toBe(0);
      expect(status.issues[0]?.message).toContain("Every rule in the schedule file is invalid");
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refresh emits updated only when the status actually changes", async () => {
    const { ctx, state, dir } = fakeScheduleCtx({}, peakSchedule);
    try {
      const plugin = defineModelSchedule(deps(dir));
      const cleanup = await plugin.setup(ctx as never);
      await new Promise((resolve) => setTimeout(resolve, 30));
      const before = state.shown.length;
      const loadsBefore = state.reloads;
      await state.rpc!.refresh();
      await state.rpc!.refresh();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(state.shown.length).toBe(before);
      expect(state.reloads).toBe(loadsBefore);

      writeFileSync(join(dir, "model-schedule.jsonc"), JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "fallback" } }] }));
      await state.rpc!.refresh();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(state.shown.length).toBe(before + 1);
      expect(state.shown.at(-1)?.current?.modelID).toBe("fallback");
      expect(state.reloads).toBe(loadsBefore + 1);
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup tolerates a ctx without rpc", async () => {
    const { ctx, dir } = fakeScheduleCtx({}, peakSchedule);
    try {
      delete (ctx as AnyRecord).rpc;
      const plugin = defineModelSchedule(deps(dir));
      const cleanup = await plugin.setup(ctx as never);
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tui status formatting", () => {
  test("statusLines shows the model, rule, boundary, schedule and warnings", () => {
    const status: ScheduleStatus = {
      scheduleFile: "/tmp/model-schedule.jsonc",
      current: { providerID: "Acme", modelID: "peak", ruleIndex: 1 },
      nextBoundary: "2026-01-06T04:00:00.000Z",
      rules: 2,
      totalRules: 2,
      schedule: [],
      warnings: ["holiday data missing"],
      error: null,
      issues: [{ level: "warning", code: "warning", message: "holiday data missing" }],
      state: "ok",
      lastGoodKept: false,
      updatedAt: "2026-01-06T02:00:00.000Z",
    };
    const lines = statusLines(status);
    expect(lines.join("\n")).toContain("Acme/peak");
    expect(lines.join("\n")).toContain("Next change: 2026-01-06T04:00:00.000Z");
    expect(lines.join("\n")).toContain("Schedule file: /tmp/model-schedule.jsonc");
    expect(lines.join("\n")).toContain("Warnings:\n  - holiday data missing");
    expect(
      statusLines({
        ...status,
        current: null,
        nextBoundary: null,
        error: "boom",
        warnings: [],
        issues: [{ level: "error", code: "file-missing", message: "boom" }],
        state: "missing",
      }).join("\n"),
    ).toContain("Error: boom");
  });

  test("statusLines shows a hint for a missing file and the last-good notice", () => {
    const status: ScheduleStatus = {
      scheduleFile: "/tmp/model-schedule.jsonc",
      current: { providerID: "Acme", modelID: "peak", ruleIndex: 1 },
      nextBoundary: "2026-01-06T04:00:00.000Z",
      rules: 2,
      totalRules: 2,
      schedule: [],
      warnings: [],
      error: "Schedule file not found",
      issues: [{ level: "error", code: "file-missing", message: "Schedule file not found" }],
      state: "ok",
      lastGoodKept: true,
      updatedAt: "2026-01-06T02:00:00.000Z",
    };
    const text = statusLines(status).join("\n");
    expect(text).toContain("Error: Schedule file not found");
    expect(text).toContain("Hint: Create the file");
    expect(text).toContain("Note: Last valid schedule is still active.");
  });
});