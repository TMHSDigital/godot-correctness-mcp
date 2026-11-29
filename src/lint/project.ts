import type { Node } from "web-tree-sitter";
import { readSource, scriptFiles } from "../project/files.js";
import { apiVersionNote, pinnedVersionFor } from "../project/godot-version.js";
import { compareText } from "../project/walk.js";
import { loadConfig, type ResolvedConfig } from "./config.js";
import { lintSource } from "./engine.js";
import type { Finding } from "./types.js";

export interface ProjectLintResult {
  root: string;
  /** Godot version declared in project.godot, or null. `apiVersion` is the data version actually checked against. */
  godotVersion: string | null;
  /** The bundled API data version removed-api-usage checks against by default, or null when there is none. */
  apiVersion: string | null;
  /** Set when apiVersion differs from godotVersion (e.g. the project is newer than the bundled data). */
  apiVersionNote: string | null;
  fileCount: number;
  findings: Finding[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

/** Walk a project root, lint every included .gd file, and aggregate findings. */
export async function lintProject(
  root: string,
  config?: ResolvedConfig,
  opts: {
    /**
     * Restrict linting to these root-relative POSIX paths (intersected with
     * include/exclude). Undefined lints every included file.
     */
    only?: Iterable<string>;
    /** Called with each parsed file's tree before it is freed (lets `report` reuse the parse). */
    onTree?: (file: { full: string; rel: string; source: string }, tree: Node) => void;
  } = {},
): Promise<ProjectLintResult> {
  const cfg = config ?? loadConfig(root);
  const only = opts.only ? new Set(opts.only) : null;
  const files = scriptFiles(root, cfg).filter(({ rel }) => !only || only.has(rel));

  const findings: Finding[] = [];
  for (const { full, rel } of files) {
    const source = readSource(root, cfg, full);
    const onTree = opts.onTree;
    findings.push(...(await lintSource(rel, source, cfg, onTree && ((tree) => onTree({ full, rel, source }, tree)))));
  }

  findings.sort(compareFindings);

  return {
    root,
    godotVersion: cfg.projectGodotVersion,
    apiVersion: pinnedVersionFor(cfg.projectGodotVersion),
    apiVersionNote: apiVersionNote(cfg.projectGodotVersion),
    fileCount: files.length,
    findings,
    ...severityCounts(findings),
  };
}

/** Order findings by file, then line, then column. */
export function compareFindings(a: Finding, b: Finding): number {
  return compareText(a.file, b.file) || a.line - b.line || a.col - b.col;
}

/** Count findings per severity. */
export function severityCounts(findings: Finding[]): Pick<ProjectLintResult, "errorCount" | "warningCount" | "infoCount"> {
  return {
    errorCount: findings.filter((f) => f.severity === "error").length,
    warningCount: findings.filter((f) => f.severity === "warning").length,
    infoCount: findings.filter((f) => f.severity === "info").length,
  };
}
