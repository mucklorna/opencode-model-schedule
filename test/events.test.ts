import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineModelSchedule } from "../src/index.ts";

describe("registry events", () => {
  test("provider/model/config events trigger a refresh and reload when the model changes", async () => {
    let providerReady = false;
    let subscribed = false;
    const dir = await mkdtemp(join(tmpdir(), "tr-ev-"));
    const file = join(dir, "model-schedule.jsonc");
    await writeFile(file, JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "a" } }] }));
    let current: { providerID: string; modelID: string } | undefined;
    let reloads = 0;
    let cb: ((editor: { default: { get(): typeof current; set(p: string, m: string): void } }) => void) | undefined;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* subscription(options: { signal: AbortSignal }) {
      subscribed = true;
      await gate;
      if (options.signal.aborted) return;
      yield { type: "provider.updated" };
      await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    const ctx = {
      options: { scheduleFile: file },
      provider: { list: async () => ({ data: providerReady ? [{ id: "Acme" }] : [] }) },
      model: {
        list: async () => ({ data: providerReady ? [{ id: "Acme/a", modelID: "a", providerID: "Acme", enabled: true }] : [] }),
        reload: async () => {
          reloads++;
          cb?.({ default: { get: () => current, set: (p: string, m: string) => (current = { providerID: p, modelID: m }) } });
        },
        transform: async (callback: NonNullable<typeof cb>) => {
          cb = callback;
          return { dispose: async () => {} };
        },
      },
      event: { subscribe: (options: { signal: AbortSignal }) => subscription(options) },
    };
    const plugin = defineModelSchedule({
      env: {},
      home: dir,
      cacheDir: join(dir, "cache"),
      warn: () => {},
      watch: () => ({ close: () => {} }),
      timers: { setTimer: () => () => {}, setInterval: () => () => {} },
    });
    const cleanup = await plugin.setup(ctx as never);
    try {
      // No provider at startup: the default is untouched
      expect(current).toBeUndefined();
      expect(subscribed).toBe(true);
      // The provider becomes available and emits provider.updated / model.updated
      providerReady = true;
      release?.();
      const start = Date.now();
      while (current === undefined && Date.now() - start < 2000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(current).toEqual({ providerID: "Acme", modelID: "a" });
      expect(reloads).toBeGreaterThanOrEqual(2);
    } finally {
      await cleanup?.();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("warns when an event-triggered refresh fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tr-ev-"));
    const file = join(dir, "model-schedule.jsonc");
    await writeFile(file, JSON.stringify({ rules: [{ model: { providerID: "Acme", modelID: "a" } }] }));
    let listCalls = 0;
    async function* subscription(options: { signal: AbortSignal }) {
      yield { type: "provider.updated" };
      await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    const ctx = {
      options: { scheduleFile: file },
      provider: { list: async () => ({ data: [{ id: "Acme" }] }) },
      model: {
        list: async () => {
          listCalls++;
          if (listCalls > 1) throw new Error("registry unavailable");
          return { data: [{ id: "Acme/a", modelID: "a", providerID: "Acme", enabled: true }] };
        },
        reload: async () => {},
        transform: async () => ({ dispose: async () => {} }),
      },
      event: { subscribe: (options: { signal: AbortSignal }) => subscription(options) },
    };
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
    try {
      const start = Date.now();
      while (!warnings.some((text) => text.includes("Couldn't refresh the schedule")) && Date.now() - start < 2000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(warnings.some((text) => text.includes("Couldn't refresh the schedule"))).toBe(true);
    } finally {
      await cleanup?.();
      await rm(dir, { recursive: true, force: true });
    }
  });
});