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