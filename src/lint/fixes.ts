import type { Finding, FixEdit } from "./types.js";

function lineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  return starts;
}

/** An applied edit as string offsets into the original source (end exclusive). */
export interface OffsetEdit {
  start: number;
  end: number;
  replacement: string;
}

/**
 * Apply the fixes attached to `findings` to one file's source. A fix whose
 * edits overlap an already-applied fix is skipped (its finding stays for the
 * next run). Returns the new source, how many fixes were applied, and the
 * applied edits in source order.
 */
export function applyFixes(
  source: string,
  findings: Finding[],
): { source: string; applied: number; edits: OffsetEdit[] } {
  const starts = lineStarts(source);
  const offset = (line: number, col: number): number => (starts[line - 1] ?? source.length) + col - 1;

  const taken: [number, number][] = [];
  const edits: OffsetEdit[] = [];
  let applied = 0;
  for (const f of findings) {
    if (!f.fix) continue;
    const ranges = f.fix.edits.map((e: FixEdit) => ({
      start: offset(e.startLine, e.startCol),
      end: offset(e.endLine, e.endCol),
      replacement: e.replacement,
    }));
    const overlaps = ranges.some((r) =>
      taken.some(([s, e]) => r.start < e && s < r.end || (r.start === r.end && r.start === s && s === e)),
    );
    if (overlaps) continue;
    for (const r of ranges) {
      taken.push([r.start, r.end]);
      edits.push(r);
    }
    applied++;
  }
  // Apply back to front so earlier offsets stay valid.
  const backToFront = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = source;
  for (const e of backToFront) out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  return { source: out, applied, edits: [...edits].sort((a, b) => a.start - b.start || a.end - b.end) };
}

const CONTEXT = 3;

/** Lines of a text, without their terminators (a trailing newline adds no empty line). */
function splitLines(text: string): string[] {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  if (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * A unified diff (`--- a/<file>` / `+++ b/<file>`, 3 lines of context) of the
 * applied `edits` against `source`. Empty when there are no edits.
 */
export function unifiedDiff(file: string, source: string, edits: OffsetEdit[]): string {
  if (edits.length === 0) return "";
  const starts = lineStarts(source);
  const oldLines = splitLines(source);
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Group edits into blocks of whole old lines [from, to] (0-based, inclusive).
  const blocks: { from: number; to: number; edits: OffsetEdit[] }[] = [];
  for (const e of edits) {
    const from = lineOf(e.start);
    const to = Math.max(from, lineOf(Math.max(e.start, e.end - 1)));
    const last = blocks.at(-1);
    if (last && from <= last.to + 1) {
      last.to = Math.max(last.to, to);
      last.edits.push(e);
    } else blocks.push({ from, to, edits: [e] });
  }
  const changes = blocks.map((b) => {
    const base = starts[b.from]!;
    const end = starts[b.to + 1] ?? source.length;
    let text = source.slice(base, end);
    for (const e of [...b.edits].sort((x, y) => y.start - x.start)) {
      text = text.slice(0, e.start - base) + e.replacement + text.slice(e.end - base);
    }
    return { from: b.from, to: b.to, newLines: splitLines(text) };
  });

  // Merge changes whose context overlaps into hunks.
  const out = [`--- a/${file}`, `+++ b/${file}`];
  let delta = 0; // new-file line offset from changes already emitted
  for (let i = 0; i < changes.length; ) {
    let j = i;
    while (j + 1 < changes.length && changes[j + 1]!.from - changes[j]!.to - 1 <= 2 * CONTEXT) j++;
    const hunkFrom = Math.max(0, changes[i]!.from - CONTEXT);
    const hunkTo = Math.min(oldLines.length - 1, changes[j]!.to + CONTEXT);
    const body: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    let line = hunkFrom;
    let hunkDelta = 0;
    for (let k = i; k <= j; k++) {
      const c = changes[k]!;
      for (; line < c.from; line++, oldCount++, newCount++) body.push(` ${oldLines[line]}`);
      for (let l = c.from; l <= c.to && l < oldLines.length; l++, oldCount++) body.push(`-${oldLines[l]}`);
      for (const n of c.newLines) {
        body.push(`+${n}`);
        newCount++;
      }
      hunkDelta += c.newLines.length - (Math.min(c.to, oldLines.length - 1) - c.from + 1);
      line = c.to + 1;
    }
    for (; line <= hunkTo; line++, oldCount++, newCount++) body.push(` ${oldLines[line]}`);
    const range = (start: number, count: number): string => (count === 1 ? `${start}` : `${start},${count}`);
    const oldStart = oldCount === 0 ? hunkFrom : hunkFrom + 1;
    const newStart = newCount === 0 ? hunkFrom + delta : hunkFrom + delta + 1;
    out.push(`@@ -${range(oldStart, oldCount)} +${range(newStart, newCount)} @@`, ...body);
    delta += hunkDelta;
    i = j + 1;
  }
  return out.join("\n") + "\n";
}
