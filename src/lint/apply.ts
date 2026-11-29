import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareText } from "../project/walk.js";
import { applyFixes, unifiedDiff } from "./fixes.js";
import type { Finding } from "./types.js";

/** The fixes for one file: its new contents and a unified diff. */
export interface PlannedFix {
  /** Root-relative POSIX path. */
  file: string;
  full: string;
  applied: number;
  after: string;
  diff: string;
}

/**
 * Work out every fix in `findings`, file by file, without writing anything.
 * Files are read fresh from disk. Files where no fix applies are left out.
 */
export function planFixes(root: string, findings: Finding[]): PlannedFix[] {
  const byFile = new Map<string, Finding[]>();
  for (const f of findings) {
    if (!f.fix) continue;
    const list = byFile.get(f.file);
    if (list) list.push(f);
    else byFile.set(f.file, [f]);
  }
  const plan: PlannedFix[] = [];
  for (const file of [...byFile.keys()].sort(compareText)) {
    const full = join(root, file);
    const before = readFileSync(full, "utf-8");
    const r = applyFixes(before, byFile.get(file)!);
    if (r.applied === 0) continue;
    plan.push({ file, full, applied: r.applied, after: r.source, diff: unifiedDiff(file, before, r.edits) });
  }
  return plan;
}

/** Write planned fixes to disk. */
export function writeFixes(plan: PlannedFix[]): void {
  for (const p of plan) writeFileSync(p.full, p.after);
}
