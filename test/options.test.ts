import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeOptions, defaultScheduleFile, expandHome, resolveConfigDir } from "../src/options.ts";
import { watchFile } from "../src/scheduleFile.ts";

async function waitFor(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met within timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("options", () => {
  test("defaults to ~/.config/opencode/model-schedule.jsonc and 15 minutes", () => {
    const diagnostics: string[] = [];
    const options = normalizeOptions(undefined, diagnostics, {}, "/home/u");
    expect(options.scheduleFile).toBe(join("/home/u", ".config", "opencode", "model-schedule.jsonc"));
    expect(options.intervalMinutes).toBe(15);
    expect(diagnostics).toEqual([]);
  });

  test("honors XDG_CONFIG_HOME", () => {
    expect(resolveConfigDir({ XDG_CONFIG_HOME: "/xdg" }, "/home/u")).toBe(join("/xdg", "opencode"));
    expect(defaultScheduleFile({}, "/home/u")).toBe(join("/home/u", ".config", "opencode", "model-schedule.jsonc"));
  });

  test("expands a leading tilde", () => {
    expect(expandHome("~/x.jsonc", "/home/u")).toBe(join("/home/u", "x.jsonc"));
    expect(expandHome("C:/x.jsonc", "/home/u")).toBe("C:/x.jsonc");
    expect(expandHome("~", "/home/u")).toBe("/home/u");
  });

  test("applies valid overrides and ignores switchActive", () => {
    const diagnostics: string[] = [];
    const options = normalizeOptions(
      { scheduleFile: "~/sched.jsonc", intervalMinutes: 5, switchActive: true },
      diagnostics,
      {},
      "/home/u",
    );
    expect(options.scheduleFile).toBe(join("/home/u", "sched.jsonc"));
    expect(options.intervalMinutes).toBe(5);
    expect(diagnostics.join("\n")).toContain('unknown option "switchActive"');
  });

  test("falls back on invalid values with diagnostics", () => {
    const diagnostics: string[] = [];
    const options = normalizeOptions({ scheduleFile: 5, intervalMinutes: 0 }, diagnostics, {}, "/home/u");
    expect(options.intervalMinutes).toBe(15);
    expect(options.scheduleFile).toBe(join("/home/u", ".config", "opencode", "model-schedule.jsonc"));
    expect(diagnostics.join("\n")).toContain("scheduleFile");
    expect(diagnostics.join("\n")).toContain("intervalMinutes");
  });

  test("rejects a non-object options value", () => {
    const diagnostics: string[] = [];
    normalizeOptions([] as unknown as Record<string, unknown>, diagnostics, {}, "/home/u");
    expect(diagnostics.join("\n")).toContain("must be an object");
  });
});

describe("watchFile", () => {
  test("notices write, rename and delete in the watched directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-watch-"));
    try {
      const file = join(dir, "model-schedule.jsonc");
      writeFileSync(file, "{}");
      let events = 0;
      const handle = watchFile(file, () => {
        events++;
      }, 50);
      expect(handle.active).toBe(true);
      try {
        // atomic save: write a sibling then rename over the target
        const tmp = join(dir, "model-schedule.jsonc.tmp");
        writeFileSync(tmp, `{ "rules": [] }`);
        renameSync(tmp, file);
        await waitFor(() => events >= 1);
        const before = events;
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(events).toBe(before);
        rmSync(file);
        await waitFor(() => events > before);
      } finally {
        handle.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ignores watcher errors", () => {
    let onError: ((error: Error) => void) | undefined;
    let closed = 0;
    const handle = watchFile("/tmp/model-schedule.jsonc", () => {}, 50, (() => ({
      on: (event: string, callback: (error: Error) => void) => {
        if (event === "error") onError = callback;
      },
      close: () => {
        closed++;
      },
    })) as never);
    expect(handle.active).toBe(true);
    expect(onError).toBeDefined();
    expect(() => onError!(new Error("boom"))).not.toThrow();
    handle.close();
    expect(closed).toBe(1);
  });

  test("does not throw when the directory does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "model-schedule-watch-"));
    rmSync(dir, { recursive: true, force: true });
    const handle = watchFile(join(dir, "model-schedule.jsonc"), () => {});
    expect(handle.active).toBe(false);
    handle.close();
    expect(existsSync(dir)).toBe(false);
  });
});