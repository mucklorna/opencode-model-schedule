import { describe, expect, test } from "bun:test";
import { defaultTimers, ModelScheduleEngine } from "../src/engine.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("default timers and defaults", () => {
  test("defaultTimers invoke and cancel real timers", async () => {
    let fired = 0;
    const cancelTimer = defaultTimers.setTimer(() => {
      fired++;
    }, 1);
    cancelTimer();
    const cancelInterval = defaultTimers.setInterval(() => {
      fired++;
    }, 5);
    await new Promise((resolve) => setTimeout(resolve, 20));
    cancelInterval();
    expect(fired).toBeGreaterThan(0);
  });

  test("engine falls back to console and real timers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-def-"));
    try {
      const file = join(dir, "model-schedule.jsonc");
      writeFileSync(file, JSON.stringify({ rules: [{ model: { providerID: "A", modelID: "m" } }] }));
      const warn = console.warn;
      const info = console.info;
      console.warn = () => {};
      console.info = () => {};
      try {
        const engine = new ModelScheduleEngine({
          scheduleFile: file,
          intervalMinutes: 15,
          validate: async () => () => ({ ok: true }),
          onReload: () => {},
          cacheDir: join(dir, "cache"),
          watch: () => ({ close: () => {} }),
        });
        await engine.refresh("startup");
        expect(engine.currentModel()?.modelID).toBe("m");
        engine.start();
        engine.dispose();
      } finally {
        console.warn = warn;
        console.info = info;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});