import { describe, expect, test } from "bun:test";
import { issueHint, type StatusIssue } from "../src/status.ts";

describe("issueHint", () => {
  test("gives a hint for every blocking issue code", () => {
    const codes: Array<[StatusIssue["code"], string]> = [
      ["file-missing", "scheduleFile"],
      ["file-unreadable", "permissions"],
      ["invalid-json", "trailing commas"],
      ["invalid-schedule", "rules"],
      ["no-valid-rules", "error messages"],
    ];
    for (const [code, hintFragment] of codes) {
      expect(issueHint({ level: "error", code, message: "x" })).toContain(hintFragment);
    }
  });

  test("returns undefined for warnings and unknown codes", () => {
    expect(issueHint({ level: "warning", code: "warning", message: "x" })).toBeUndefined();
    expect(issueHint({ level: "error", code: "unknown-code", message: "x" })).toBeUndefined();
  });

  test("gives a refresh hint", () => {
    expect(issueHint({ level: "error", code: "refresh-failed", message: "x" })).toContain("server log");
  });
});