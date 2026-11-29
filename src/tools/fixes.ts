import { isAbsolute, join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { applyBaseline, readBaseline } from "../baseline.js";
import { planFixes, writeFixes } from "../lint/apply.js";
import { loadConfig } from "../lint/config.js";
import { lintProject } from "../lint/project.js";
import { requireDir } from "../project/walk.js";
import { NARROW_ARGS, narrowArgs } from "./narrowing.js";
import { BASELINE_ARG, fail, guard } from "./result.js";

/** Register apply_fixes: preview (default) or apply machine-applicable lint fixes. */
export function registerFixTools(server: McpServer): void {
  server.registerTool(
    "apply_fixes",
    {
      description:
        "Preview or apply the machine-applicable lint fixes in a project (today: missing-onready adds " +
        "@onready). By default this is a dry run: it returns a unified diff per file and writes nothing. " +
        "Pass dryRun: false to write the fixes. The only tool that can change files. Narrow with " +
        "files/changedSince or rules; with 'baseline', baselined findings are left alone.",
      inputSchema: {
        path: z.string().min(1).describe("Path to the Godot project root"),
        dryRun: z
          .boolean()
          .optional()
          .describe("Default true: return diffs only. false writes the fixes to disk."),
        rules: z
          .array(z.string().min(1))
          .optional()
          .describe("Only apply fixes from these rule ids (default: every rule that has a fix)."),
        baseline: BASELINE_ARG,
        ...NARROW_ARGS,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, dryRun, rules, baseline, files, changedSince }) =>
      guard(async () => {
        requireDir(path);
        const cfg = loadConfig(path);
        const n = narrowArgs(path, cfg, "lint", { files, changedSince });
        let findings = (await lintProject(path, cfg, { only: n.scope?.lint })).findings.filter((f) => f.fix);
        if (rules) {
          const wanted = new Set(rules);
          findings = findings.filter((f) => wanted.has(f.ruleId));
        }
        if (baseline) {
          const file = isAbsolute(baseline) ? baseline : join(path, baseline);
          findings = applyBaseline(path, findings, readBaseline(file), n.baselineScope).newFindings;
        }
        const plan = planFixes(path, findings);
        const write = dryRun === false;
        const failed = write ? writeFixes(plan).failed : [];
        const failedFiles = new Set(failed.map((f) => f.file));
        const done = plan.filter((p) => !failedFiles.has(p.file));
        const result = {
          root: path,
          dryRun: !write,
          applied: done.reduce((sum, p) => sum + p.applied, 0),
          fileCount: done.length,
          files: done.map((p) => ({ file: p.file, applied: p.applied, diff: p.diff })),
          ...(failed.length > 0 ? { failed } : {}),
          ...n.extra,
        };
        // Partial writes are an error the client must notice, with what did get written.
        return failed.length > 0 ? fail(`could not write ${failed.length} file(s): ${JSON.stringify(result)}`) : result;
      }),
  );
}
