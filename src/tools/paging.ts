import { z } from "zod";
import type { CommandPayload } from "../baseline-payload.js";
import type { Finding } from "../lint/types.js";
import { compareText } from "../project/walk.js";

/** Findings returned per call unless `maxFindings` says otherwise. */
export const DEFAULT_MAX_FINDINGS = 500;

/** Files listed in a summary's `byFile` (most findings first). */
const SUMMARY_FILES = 100;

export const PAGING_ARGS = {
  maxFindings: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      `Maximum number of findings to return (default ${DEFAULT_MAX_FINDINGS}). Counts always cover every ` +
        "finding; when findings are cut, a 'page' object gives the total and the next offset.",
    ),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Skip this many findings, to fetch the next page (use 'page.nextOffset')."),
  summary: z
    .boolean()
    .optional()
    .describe(
      "Return counts per rule, per severity and per file (top 100) instead of the findings themselves. " +
        "Useful as a first call on a large project.",
    ),
};

export interface PagingOptions {
  maxFindings?: number;
  offset?: number;
  summary?: boolean;
}

/** The findings lists of each payload kind, in output order. */
function listKeys(kind: CommandPayload["kind"]): string[] {
  return kind === "report" ? ["scenes", "project", "registries", "lint"] : ["findings"];
}

function countBy(findings: Finding[], key: (f: Finding) => string): Record<string, number> {
  const counts = new Map<string, number>();
  for (const f of findings) counts.set(key(f), (counts.get(key(f)) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])));
}

/**
 * Bound a tool payload so large projects do not produce responses that MCP
 * clients truncate or reject. A payload whose findings all fit is returned
 * unchanged (so it matches the CLI's JSON). Otherwise the findings lists are
 * cut to the window [offset, offset + maxFindings) across lists in output
 * order, and `page` is added. Counts in the payload stay complete.
 * `summary` replaces the findings with per-rule, per-severity and per-file counts.
 */
export function pagePayload(
  kind: CommandPayload["kind"],
  payload: Record<string, unknown>,
  opts: PagingOptions,
): Record<string, unknown> {
  const keys = listKeys(kind);
  const lists = keys.map((k) => (payload[k] as Finding[] | undefined) ?? []);
  const all = lists.flat();
  if (opts.summary) {
    const out: Record<string, unknown> = { ...payload };
    for (const k of keys) out[k] = [];
    const byFile = countBy(all, (f) => f.file);
    out["summary"] = {
      totalFindings: all.length,
      bySeverity: countBy(all, (f) => f.severity),
      byRule: countBy(all, (f) => f.ruleId),
      filesWithFindings: Object.keys(byFile).length,
      byFile: Object.fromEntries(Object.entries(byFile).slice(0, SUMMARY_FILES)),
    };
    return out;
  }
  const offset = opts.offset ?? 0;
  const limit = opts.maxFindings ?? DEFAULT_MAX_FINDINGS;
  if (offset === 0 && all.length <= limit) return payload;

  const out: Record<string, unknown> = { ...payload };
  let skip = offset;
  let room = limit;
  keys.forEach((k, i) => {
    const list = lists[i]!;
    const from = Math.min(skip, list.length);
    skip -= from;
    const kept = list.slice(from, from + room);
    room -= kept.length;
    out[k] = kept;
  });
  const returned = limit - room;
  const truncated = offset + returned < all.length;
  out["page"] = {
    offset,
    limit,
    returned,
    total: all.length,
    truncated,
    ...(truncated ? { nextOffset: offset + returned } : {}),
  };
  return out;
}
