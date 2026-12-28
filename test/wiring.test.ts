import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineModelSchedule } from "../src/index.ts";
import { makeValidator } from "../src/wiring.ts";
import type { ModelValidator } from "../src/engine.ts";

type AnyRecord = Record<string, unknown>;

interface FakeModel {
  readonly id: string;
  readonly modelID: string;
  readonly providerID: string;
  readonly enabled?: boolean;
}

function fakeCtx(models: FakeModel[], options: AnyRecord = {}) {
  const state = {
    defaults: [] as Array<{ providerID: string; modelID: string }>,
    currentDefault: undefined as { providerID: string; modelID: string } | undefined,
    baseDefault: undefined as { providerID: string; modelID: string } | undefined,
    transformCallback: undefined as ((editor: {
      default: { get(): { providerID: string; modelID: string } | undefined; set(p: string, m: string): void };
    }) => void) | undefined,
    reloads: 0,
    disposed: 0,
    rpcDefinition: undefined as unknown,
    rpcImpl: undefined as { status: () => Promise<unknown>; refresh: () => Promise<unknown> } | undefined,
    emitted: [] as Array<{ name: string; data: unknown }>,
    rpcDisposed: 0,
  };
  const providers = [...new Set(models.map((m) => m.providerID))].map((id) => ({ id, name: id }));
  const ctx = {
    options,
    location: { directory: "/tmp/project" },
    provider: {
      list: async () => ({ data: providers }),
    },
    model: {
      list: async () => ({ data: models }),
      reload: async () => {
        state.reloads++;
        state.currentDefault = state.baseDefault;
        if (state.transformCallback) {
          const editor = {
            default: {
              get: () => state.currentDefault,
              set: (providerID: string, modelID: string) => {
                state.currentDefault = { providerID, modelID };
                state.defaults.push({ providerID, modelID });
              },
            },
          };
          state.transformCallback(editor);
        }
      },
      transform: async (callback: NonNullable<typeof state.transformCallback>) => {
        state.transformCallback = callback;
        return {
          dispose: async () => {
            state.disposed++;
            state.transformCallback = undefined;
          },
        };
      },
    },
    rpc: {
      register: async (definition: unknown, impl: NonNullable<typeof state.rpcImpl>) => {
        state.rpcDefinition = definition;
        state.rpcImpl = impl;
        return {
          events: {
            emit: async (name: string, data: unknown) => {
              state.emitted.push({ name, data });
            },
          },
          dispose: async () => {
            state.rpcDisposed++;
          },
        };
      },
    },
  };
  return { ctx, state };
}

const peakSchedule = `{
  "rules": [
    { "when": { "tz": "UTC", "windows": ["01:00-04:00"] }, "model": { "providerID": "Acme", "modelID": "peak" } },
    { "model": { "providerID": "Acme", "modelID": "fallback" } }
  ]
}`;

describe("wiring", () => {
  test("makeValidator reports missing provider, missing model, disabled model, and accepts a good model", async () => {
    const registry = {
      provider: { list: async () => ({ data: [{ id: "Acme" }] }) },
      model: {
        list: async () => ({
          data: [
            { id: "Acme/peak", modelID: "peak", providerID: "Acme", enabled: true },
            { id: "Acme/off", modelID: "off", providerID: "Acme", enabled: false },
          ],
        }),
        reload: async () => {},
      },
    };
    const validate = await makeValidator(registry);
    expect(await validate({ providerID: "Acme", modelID: "peak" })).toEqual({ ok: true });
    expect(((await validate({ providerID: "Nope", modelID: "peak" })) as { ok: false; diagnostic: string }).diagnostic).toContain("provider");
    const missing = (await validate({ providerID: "Acme", modelID: "nope" })) as { ok: false; diagnostic: string };
    expect(missing.diagnostic).toContain("not available");
    expect(missing.diagnostic).toContain("off, peak");
    const disabled = (await validate({ providerID: "Acme", modelID: "off" })) as { ok: false; diagnostic: string };
    expect(disabled.diagnostic).toContain("disabled");
  });

  test("makeValidator tolerates bare arrays and reports an empty model list", async () => {
    const registry = {
      provider: { list: async () => [{ id: "P" }] },
      model: {
        list: async () => [{ modelID: "m", providerID: "P", enabled: true }],
        reload: async () => {},
      },
    };
    const validate = await makeValidator(registry);
    expect(await validate({ providerID: "P", modelID: "m" })).toEqual({ ok: true });
    const empty = await makeValidator({
      provider: { list: async () => [{ id: "P" }] },
      model: { list: async () => [], reload: async () => {} },
    });
    const check = (await empty({ providerID: "P", modelID: "m" })) as { ok: false; diagnostic: string };
    expect(check.diagnostic).toContain("no models available");
  });

  test("setup applies the selected default and dispose restores it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const scheduleFile = join(dir, "model-schedule.jsonc");
      writeFileSync(scheduleFile, peakSchedule);
      const models: FakeModel[] = [
        { id: "Acme/peak", modelID: "peak", providerID: "Acme", enabled: true },
        { id: "Acme/fallback", modelID: "fallback", providerID: "Acme", enabled: true },
      ];
      const { ctx, state } = fakeCtx(models, { scheduleFile });
      state.baseDefault = { providerID: "Acme", modelID: "fallback" };
      const seenWarnings: string[] = [];
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: (text) => seenWarnings.push(text),
        watch: () => ({ close: () => {} }),
        timers: {
          setTimer: () => () => {},
          setInterval: () => () => {},
        },
        fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
      });
      const cleanup = await plugin.setup(ctx as never);
      expect(plugin.id).toBe("model-schedule");
      expect(state.currentDefault).toEqual({ providerID: "Acme", modelID: "peak" });
      expect(state.reloads).toBeGreaterThanOrEqual(1);
      await cleanup?.();
      expect(state.disposed).toBe(1);
      // After the transform is disposed a reload replays no plugin default: the configured one returns.
      await ctx.model.reload();
      expect(state.currentDefault).toEqual({ providerID: "Acme", modelID: "fallback" });
      expect(seenWarnings.join("\n")).not.toContain("model-schedule:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup warns on a missing schedule and leaves the default untouched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const { ctx, state } = fakeCtx([], { scheduleFile: join(dir, "missing.jsonc") });
      const warnings: string[] = [];
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        warn: (text) => warnings.push(text),
        watch: () => ({ close: () => {} }),
        timers: { setTimer: () => () => {}, setInterval: () => () => {} },
      });
      const cleanup = await plugin.setup(ctx as never);
      expect(state.currentDefault).toBeUndefined();
      expect(warnings.join("\n")).toContain("Schedule file not found");
      expect(state.reloads).toBe(1);
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup validates models and skips missing ones with a diagnostic", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const scheduleFile = join(dir, "model-schedule.jsonc");
      writeFileSync(scheduleFile, peakSchedule);
      const { ctx, state } = fakeCtx([{ id: "Acme/fallback", modelID: "fallback", providerID: "Acme", enabled: true }], {
        scheduleFile,
      });
      const warnings: string[] = [];
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: (text) => warnings.push(text),
        watch: () => ({ close: () => {} }),
        timers: { setTimer: () => () => {}, setInterval: () => () => {} },
        fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
      });
      const cleanup = await plugin.setup(ctx as never);
      expect(state.currentDefault).toEqual({ providerID: "Acme", modelID: "fallback" });
      expect(warnings.join("\n")).toContain('model "peak" is not available');
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup cleans up registrations when the startup refresh fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const scheduleFile = join(dir, "model-schedule.jsonc");
      writeFileSync(scheduleFile, peakSchedule);
      const { ctx, state } = fakeCtx([], { scheduleFile });
      ctx.model.list = async () => {
        throw new Error("registry unavailable");
      };
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        warn: () => {},
        watch: () => ({ close: () => {} }),
        timers: { setTimer: () => () => {}, setInterval: () => () => {} },
      });
      await expect(plugin.setup(ctx as never)).rejects.toThrow("registry unavailable");
      expect(state.disposed).toBe(1);
      expect(state.rpcDisposed).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup uses console.warn with the plugin prefix when no warn is injected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    const originalWarn = console.warn;
    const seen: string[] = [];
    console.warn = (...args: unknown[]) => {
      seen.push(args.map(String).join(" "));
    };
    try {
      const { ctx } = fakeCtx([], { scheduleFile: join(dir, "missing.jsonc") });
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        watch: () => ({ close: () => {} }),
        timers: { setTimer: () => () => {}, setInterval: () => () => {} },
      });
      const cleanup = await plugin.setup(ctx as never);
      expect(seen.join("\n")).toContain("model-schedule: Schedule file not found");
      await cleanup?.();
    } finally {
      console.warn = originalWarn;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("heartbeat refresh reloads the registry when the selected model changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const scheduleFile = join(dir, "model-schedule.jsonc");
      writeFileSync(scheduleFile, peakSchedule);
      const models: FakeModel[] = [
        { id: "Acme/peak", modelID: "peak", providerID: "Acme", enabled: true },
        { id: "Acme/fallback", modelID: "fallback", providerID: "Acme", enabled: true },
      ];
      const { ctx, state } = fakeCtx(models, { scheduleFile });
      state.baseDefault = { providerID: "Acme", modelID: "fallback" };
      let heartbeat: (() => void) | undefined;
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: () => {},
        watch: () => ({ close: () => {} }),
        timers: {
          setTimer: () => () => {},
          setInterval: (fn) => {
            heartbeat = fn;
            return () => {};
          },
        },
        fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
      });
      const cleanup = await plugin.setup(ctx as never);
      expect(state.currentDefault).toEqual({ providerID: "Acme", modelID: "peak" });
      const reloadsBefore = state.reloads;
      writeFileSync(scheduleFile, JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "fallback" } }] }));
      expect(heartbeat).toBeDefined();
      heartbeat!();
      const start = Date.now();
      while (state.reloads <= reloadsBefore && Date.now() - start < 2000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(state.reloads).toBeGreaterThan(reloadsBefore);
      expect(state.currentDefault).toEqual({ providerID: "Acme", modelID: "fallback" });
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup ignores status event emission failures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const scheduleFile = join(dir, "model-schedule.jsonc");
      writeFileSync(scheduleFile, peakSchedule);
      const { ctx, state } = fakeCtx(
        [{ id: "Acme/peak", modelID: "peak", providerID: "Acme", enabled: true }],
        { scheduleFile },
      );
      ctx.rpc.register = async (_definition: unknown, impl: NonNullable<typeof state.rpcImpl>) => {
        state.rpcImpl = impl;
        return {
          events: {
            emit: async () => {
              throw new Error("emit failed");
            },
          },
          dispose: async () => {
            state.rpcDisposed++;
          },
        };
      };
      const warnings: string[] = [];
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        now: () => new Date(Date.UTC(2026, 0, 6, 2, 0)),
        localTz: "UTC",
        warn: (text) => warnings.push(text),
        watch: () => ({ close: () => {} }),
        timers: { setTimer: () => () => {}, setInterval: () => () => {} },
        fetchImpl: (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch,
      });
      const cleanup = await plugin.setup(ctx as never);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(warnings.join("\n")).not.toContain("emit failed");
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("options diagnostics are reported via warn", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-wire-"));
    try {
      const scheduleFile = join(dir, "model-schedule.jsonc");
      writeFileSync(scheduleFile, JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "fallback" } }] }));
      const { ctx } = fakeCtx([{ id: "Acme/fallback", modelID: "fallback", providerID: "Acme", enabled: true }], {
        scheduleFile,
        switchActive: true,
      });
      const warnings: string[] = [];
      const plugin = defineModelSchedule({
        env: {},
        home: dir,
        cacheDir: join(dir, "cache"),
        warn: (text) => warnings.push(text),
        watch: () => ({ close: () => {} }),
        timers: { setTimer: () => () => {}, setInterval: () => () => {} },
      });
      const cleanup = await plugin.setup(ctx as never);
      expect(warnings.join("\n")).toContain('unknown option "switchActive"');
      await cleanup?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

export type { ModelValidator };