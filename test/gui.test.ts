import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { issueHint } from "../src/status.ts";

const source = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8");

test("toggle command carries the schedule slash name", () => {
  expect(source).toMatch(/id:\s*"toggle"[\s\S]*?slash:\s*\{\s*name:\s*"schedule"\s*\}/);
});

test("panel imports the shared status type instead of redeclaring it", () => {
  expect(source).toMatch(/import\s+type\s+\{\s*ScheduleStatus\s*\}\s+from\s+"\.\.\/src\/status\.ts"/);
  expect(source).not.toMatch(/interface\s+ScheduleStatusView/);
});

test("panel unwraps the RPC output envelope before storing status", () => {
  const unpack = source.match(/const\s+json\s*=[\s\S]*?as\s+ScheduleStatus/);
  expect(unpack).not.toBeNull();
  expect(unpack![0]).toMatch(/output\??:/);
  expect(source).not.toMatch(/status:\s*result\.json\s+as\s+ScheduleStatus/);
});

test("panel refreshes when the server emits the updated event", () => {
  expect(source).toMatch(/Server\.OnEvent\(\s*"rpc\.model-schedule\.updated"/);
});

test("panel calls status and refresh rpc methods", () => {
  expect(source).toMatch(/RpcAsync\(\s*"model-schedule",\s*"status"/);
  expect(source).toMatch(/RpcAsync\(\s*"model-schedule",\s*"refresh"/);
});

test("panel catches rpc failures and shows the error state", () => {
  expect(source).toContain("catch (error)");
  expect(source).toContain('tag: "error"');
});

test("GUI hint table stays in sync with issueHint", () => {
  const hints = new Map<string, string>();
  for (const match of source.matchAll(/^\s*"([a-z-]+)":\s*(?:"([^"]*)"|'([^']*)'),?\s*$/gm)) {
    hints.set(match[1]!, match[2] ?? match[3] ?? "");
  }
  for (const code of ["file-missing", "file-unreadable", "invalid-json", "invalid-schedule", "no-valid-rules", "refresh-failed"]) {
    expect(hints.get(code)).toBe(issueHint({ level: "error", code, message: "x" }));
  }
});

test("panel shows a status badge, actionable hint and copyable schedule path", () => {
  expect(source).toContain("ui.badge");
  expect(source).toContain("issueHint(issue)");
  expect(source).toContain("selectable: true");
  expect(source).toContain("Schedule file");
  expect(source).toContain("No upcoming change");
  expect(source).toContain("SCHEDULE");
  expect(source).toContain("status.schedule");
});

test("plugin manifest is a valid GUI manifest with server-rpc", () => {
  const toml = readFileSync(new URL("../gui/plugin.toml", import.meta.url), "utf8");
  expect(toml).toContain('id = "model-schedule"');
  expect(toml).toContain('capabilities = ["server-rpc"]');
  expect(toml).toContain('entry = "init.ts"');
});