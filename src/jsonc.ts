/**
 * Remove JSONC syntax (line and block comments, trailing commas) so the result
 * can be parsed with `JSON.parse`. String literals are preserved verbatim.
 * Throws `SyntaxError` on an unterminated string or block comment.
 */
export function stripJsonc(text: string): string {
  const chars = [...text];
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    const c = chars[i] ?? "";
    const next = chars[i + 1];
    if (c === '"') {
      out.push(c);
      i++;
      let closed = false;
      while (i < chars.length) {
        const ch = chars[i]!;
        out.push(ch);
        if (ch === "\\") {
          if (i + 1 < chars.length) {
            out.push(chars[i + 1]!);
            i += 2;
            continue;
          }
          throw new SyntaxError("unterminated string literal");
        }
        i++;
        if (ch === '"') {
          closed = true;
          break;
        }
      }
      if (!closed) throw new SyntaxError("unterminated string literal");
      continue;
    }
    if (c === "/" && next === "/") {
      i += 2;
      while (i < chars.length && chars[i] !== "\n" && chars[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      let closed = false;
      while (i < chars.length) {
        if (chars[i] === "*" && chars[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) throw new SyntaxError("unterminated block comment");
      out.push(" ");
      continue;
    }
    out.push(c);
    i++;
  }
  return stripTrailingCommas(out.join(""));
}

function stripTrailingCommas(text: string): string {
  const chars = [...text];
  const out: string[] = [];
  let inString = false;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (inString) {
      out.push(c);
      if (c === "\\") {
        if (i + 1 < chars.length) {
          out.push(chars[i + 1] ?? "");
          i++;
        }
        continue;
      }
      if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out.push(c);
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < chars.length && /\s/.test(chars[j]!)) j++;
      if (chars[j] === "}" || chars[j] === "]") continue;
    }
    out.push(c);
  }
  return out.join("");
}

/** Parse JSONC text. Throws `SyntaxError` with a position hint on failure. */
export function parseJsonc(text: string): unknown {
  const stripped = stripJsonc(text);
  try {
    return JSON.parse(stripped.replace(/^\uFEFF/, ""));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SyntaxError(message);
  }
}

/** 1-based line and column of a character offset. */
function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

/** Where the engine says "unexpected end": at the end of the non-whitespace content. */
function endPosition(text: string): { line: number; column: number } {
  const trimmed = text.replace(/\s+$/, "");
  return lineColumn(text, trimmed.length);
}

/**
 * Parse JSONC text, reporting failures as a line/column plus a short hint
 * instead of the engine's raw message.
 */
export function parseJsoncFriendly(text: string): unknown {
  const source = stripJsonc(text).replace(/^\uFEFF/, "");
  try {
    return JSON.parse(source);
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    if (/Expected double-quoted property name|Property name must be a string literal/i.test(raw)) {
      const at = endPosition(source);
      throw new SyntaxError(
        `invalid JSON at line ${at.line}, column ${at.column}: expected a property name in double quotes (check for a trailing comma)`,
      );
    }
    const position = /position (\d+)/i.exec(raw);
    if (position) {
      const at = lineColumn(source, Number(position[1]));
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}`);
    }
    const expected = /Expected '([^']*)'/.exec(raw);
    if (expected) {
      const at = endPosition(source);
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}: expected '${expected[1]}'`);
    }
    if (/unterminated/i.test(raw)) {
      const at = endPosition(source);
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}: unterminated string`);
    }
    if (/property name/i.test(raw)) {
      const at = endPosition(source);
      throw new SyntaxError(
        `invalid JSON at line ${at.line}, column ${at.column}: expected a property name in double quotes (check for a trailing comma)`,
      );
    }
    if (/unterminated/i.test(raw) || /unterminated string literal/i.test(raw)) {
      const at = endPosition(source);
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}: unterminated string`);
    }
    const unexpected = /Unexpected token '([^']*)'|unexpected character/i.exec(raw);
    if (unexpected) {
      const at = endPosition(source);
      const token = unexpected[1] ? ` '${unexpected[1]}'` : "";
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}: unexpected token${token}`);
    }
    const identifier = /Unexpected identifier "([^"]*)"/i.exec(raw);
    if (identifier) {
      const token = identifier[1] ?? "";
      const at = lineColumn(source, Math.max(0, source.indexOf(token)));
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}: unexpected text "${token}"`);
    }
    if (/Unable to parse JSON string/i.test(raw)) {
      const at = endPosition(source);
      throw new SyntaxError(`invalid JSON at line ${at.line}, column ${at.column}: unexpected text after the JSON value`);
    }
    throw new SyntaxError("invalid JSON");
  }
}