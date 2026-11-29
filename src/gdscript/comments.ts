/**
 * Index of a GDScript line's `#` comment start, ignoring `#` inside string
 * literals (single- or double-quoted, with backslash escapes). -1 when the line
 * has no comment.
 */
export function commentStart(line: string): number {
  let inStr: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === inStr) inStr = null;
    } else if (c === '"' || c === "'") inStr = c;
    else if (c === "#") return i;
  }
  return -1;
}

/**
 * `commentStart` for every line of a source, carrying triple-quoted string
 * state (`"""` / `'''`) across lines, so a `#` inside a multi-line string is
 * not a comment.
 */
export function commentStarts(source: string): number[] {
  return scanLines(source).map((l) => l.comment);
}

/**
 * Every line of a source as code only: the `#` comment is cut off, and the
 * content of triple-quoted strings (`"""` / `'''`, which may span lines) is
 * replaced by spaces so columns are unchanged. Regex checks over these lines
 * do not match text that only appears inside a multi-line string.
 */
export function codeLines(source: string): string[] {
  return scanLines(source).map(({ line, comment, tripleSpans }) => {
    let code = comment === -1 ? line : line.slice(0, comment);
    for (const [from, to] of tripleSpans) {
      const end = Math.min(to, code.length);
      if (from < end) code = code.slice(0, from) + " ".repeat(end - from) + code.slice(end);
    }
    return code;
  });
}

interface ScannedLine {
  line: string;
  /** Comment start, or -1. */
  comment: number;
  /** [from, to) column ranges inside triple-quoted strings, delimiters excluded. */
  tripleSpans: [number, number][];
}

function scanLines(source: string): ScannedLine[] {
  const out: ScannedLine[] = [];
  let triple: string | null = null;
  for (const line of source.split(/\r?\n/)) {
    let found = -1;
    let inStr: string | null = null;
    const spans: [number, number][] = [];
    let spanStart = triple ? 0 : -1;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (triple) {
        if (c === "\\") i++;
        else if (line.startsWith(triple, i)) {
          spans.push([spanStart, i]);
          spanStart = -1;
          triple = null;
          i += 2;
        }
      } else if (inStr) {
        if (c === "\\") i++;
        else if (c === inStr) inStr = null;
      } else if (c === '"' || c === "'") {
        if (line.startsWith(c.repeat(3), i)) {
          triple = c.repeat(3);
          i += 2;
          spanStart = i + 1;
        } else inStr = c;
      } else if (c === "#") {
        found = i;
        break;
      }
    }
    if (triple && spanStart !== -1) spans.push([spanStart, line.length]);
    out.push({ line, comment: found, tripleSpans: spans });
  }
  return out;
}
