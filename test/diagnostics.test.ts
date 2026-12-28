import { describe, expect, test } from "bun:test";
import { formatDiagnostic } from "../src/diagnostics.ts";

describe("diagnostics helpers", () => {
  test("prefixes messages with the plugin name", () => {
    expect(formatDiagnostic("hello")).toBe("model-schedule: hello");
  });
});