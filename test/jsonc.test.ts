import { describe, expect, test } from "bun:test";
import { parseJsonc, parseJsoncFriendly, stripJsonc } from "../src/jsonc.ts";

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

  test("friendly errors cover each failure shape with a position", () => {
    const cases: Array<[string, RegExp]> = [
      ['{"a": 1,, }', /expected a property name in double quotes \(check for a trailing comma\)/],
      ['{"a": 1', /expected '}'/],
      ['{"rules": [}', /unexpected token '}'/],
      ["not json", /unexpected text "not"/],
      ['{"a": "x', /unterminated string/],
      ["{ /* oops", /unterminated block comment/],
      ['{"a": 1} tail', /unexpected text after the JSON value/],
      ['{"a": +1}', /unexpected token '\+'/],
      ['{"a": "\\q"}', /Invalid JSON at line 1, column \d+$/],
      ['{"a": 1', /expected '}'/],
    ];
    for (const [text, pattern] of cases) {
      expect(() => parseJsoncFriendly(text)).toThrow(SyntaxError);
      try {
        parseJsoncFriendly(text);
      } catch (error) {
        expect((error as Error).message).toMatch(pattern);
      }
    }
    expect(parseJsoncFriendly(`{ "a": 1, /* ok */ "b": [2,], }`)).toEqual({ a: 1, b: [2] });
  });

  test("strips escapes and rejects a dangling backslash in strings", () => {
    expect(stripJsonc('{"a": "x\\"y",}')).toContain('"x\\"y"');
    expect(() => stripJsonc('{"a": "x\\')).toThrow(SyntaxError);
    expect(() => stripJsonc('{ "a": "trailing\\')).toThrow(SyntaxError);
  });
});