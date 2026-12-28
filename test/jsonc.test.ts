import { describe, expect, test } from "bun:test";
import { parseJsonc, stripJsonc } from "../src/jsonc.ts";

describe("jsonc", () => {
  test("parses comments and trailing commas", () => {
    const text = `{
      // line comment
      "rules": [
        { "model": { "providerID": "A", "modelID": "m" }, /* block */ "when": { "days": ["Mon",], }, },
      ],
    }`;
    const parsed = parseJsonc(text) as { rules: Array<{ model: { providerID: string } }> };
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0]!.model.providerID).toBe("A");
  });

  test("keeps comment-like text inside strings", () => {
    const parsed = parseJsonc(`{"a": "http://x // y /* z */", "b": "trailing,"}`) as Record<string, string>;
    expect(parsed.a).toBe("http://x // y /* z */");
    expect(parsed.b).toBe("trailing,");
  });

  test("rejects an unterminated block comment", () => {
    expect(() => stripJsonc("{ /* oops")).toThrow(SyntaxError);
  });

  test("rejects an unterminated string", () => {
    expect(() => stripJsonc('{ "a": "oops }')).toThrow(SyntaxError);
  });

  test("rejects invalid JSON after stripping", () => {
    expect(() => parseJsonc("{ nope }")).toThrow(SyntaxError);
  });
});