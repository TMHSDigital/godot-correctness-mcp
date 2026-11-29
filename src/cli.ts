#!/usr/bin/env node
import { applyBaseline, createBaseline, readBaseline, writeBaseline, type BaselineFile } from "./baseline.js";
import { applyBaselineToPayload, findingsPayload, registriesPayload, type CommandPayload } from "./baseline-payload.js";
import { isMainModule } from "./entry.js";
import { planFixes, writeFixes } from "./lint/apply.js";
import { effectiveRules } from "./lint/catalog.js";
import { loadConfig, type ResolvedConfig } from "./lint/config.js";
import { compareFindings, lintProject, severityCounts, type ProjectLintResult } from "./lint/project.js";
import type { Finding } from "./lint/types.js";
import { checkedFiles, narrowScope, noMatchMessage, type CheckScope, type NarrowCommand } from "./project/narrow.js";
import { requireDir } from "./project/walk.js";
import { toGithubAnnotations } from "./github-annotations.js";
import { toSarif } from "./sarif.js";
import { projectReport, reportFindings, validateSceneFiles } from "./scenes/report.js";
import { validateProjectConfig, validateRegistries } from "./scenes/validate.js";
import { readVersion } from "./server-info.js";

const FORMATS = ["json", "pretty", "sarif", "github"] as const;
type Format = (typeof FORMATS)[number];

function isFormat(s: string): s is Format {
  return (FORMATS as readonly string[]).includes(s);
}

interface CommandResult {
  root: string;
  findings: Finding[];
  /** Full JSON payload for --format json (already includes findings). */
  payload: unknown;
}

function commandResult(root: string, findings: Finding[], cmd: CommandPayload): CommandResult & { cmd: CommandPayload } {
  return { root, findings, payload: cmd.payload, cmd };
}

const COMMANDS = new Set([
  "lint",
  "validate-scenes",
  "validate-project",
  "validate-registries",
  "report",
]);

/** The narrowing rules each command uses for --files / --changed-since. */
const NARROW_COMMAND: Record<string, NarrowCommand> = {
  lint: "lint",
  "validate-scenes": "scenes",
  "validate-project": "project",
  "validate-registries": "registries",
  report: "report",
};

async function runCommand(
  command: string,
  root: string,
  cfg: ResolvedConfig,
  scope?: CheckScope,
): Promise<RunResult> {
  switch (command) {
    case "lint": {
      const r = await lintProject(root, cfg, { only: scope?.lint });
      return commandResult(root, r.findings, { kind: "lint", payload: r });
    }
    case "validate-scenes": {
      const findings = await validateSceneFiles(root, cfg, scope);
      return commandResult(root, findings, findingsPayload(root, findings));
    }
    case "validate-project": {
      const findings = validateProjectConfig(root, cfg, scope);
      return commandResult(root, findings, findingsPayload(root, findings));
    }
    case "validate-registries": {
      const r = validateRegistries(root, cfg, scope);
      return commandResult(root, r.findings, registriesPayload(root, r));
    }
    case "report": {
      const r = await projectReport(root, cfg, scope);
      return commandResult(root, reportFindings(r), { kind: "report", payload: r });
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

function countErrors(findings: Finding[]): number {
  return findings.filter((f) => f.severity === "error").length;
}

export function renderPretty(res: CommandResult): string {
  const lines: string[] = [];
  let lastFile = "";
  const sorted = [...res.findings].sort(compareFindings);
  for (const f of sorted) {
    if (f.file !== lastFile) {
      lines.push(`\n${f.file}`);
      lastFile = f.file;
    }
    lines.push(`  ${f.line}:${f.col}  ${f.severity.toUpperCase().padEnd(7)} ${f.ruleId}`);
    lines.push(`         ${f.message}`);
  }
  const e = countErrors(res.findings);
  const w = res.findings.filter((f) => f.severity === "warning").length;
  const i = res.findings.filter((f) => f.severity === "info").length;
  lines.push(`\n${res.findings.length} finding(s): ${e} error(s), ${w} warning(s), ${i} info.`);
  const note = (res.payload as { apiVersionNote?: string | null } | undefined)?.apiVersionNote;
  if (note) lines.push(`Note: ${note}`);
  return lines.join("\n").trimStart();
}

const FAIL_ON = ["error", "warning", "info", "none"] as const;
type FailOn = (typeof FAIL_ON)[number];

function isFailOn(s: string): s is FailOn {
  return (FAIL_ON as readonly string[]).includes(s);
}

const SEVERITY_RANK: Record<Finding["severity"], number> = { error: 3, warning: 2, info: 1 };

/** Whether any finding is at or above the --fail-on threshold. */
function fails(findings: Finding[], failOn: FailOn): boolean {
  if (failOn === "none") return false;
  const min = SEVERITY_RANK[failOn];
  return findings.some((f) => SEVERITY_RANK[f.severity] >= min);
}

interface CliArgs {
  command?: string;
  root?: string;
  format: string;
  baseline?: string;
  writeBaseline?: string;
  failOn: string;
  /** Whether --fail-on was given (it has a default, so failOn alone cannot tell). */
  failOnGiven: boolean;
  /** --files (repeatable, comma-separated). */
  files: string[];
  changedSince?: string;
  fix: boolean;
  /** --dry-run (with --fix): print the fixes as a diff, write nothing. */
  dryRun: boolean;
  help: boolean;
  version: boolean;
}

class UsageError extends Error {}

/** Options that take a value, as `--flag value` or `--flag=value`. */
const VALUE_FLAGS: Record<string, "format" | "baseline" | "writeBaseline" | "failOn" | "files" | "changedSince"> = {
  "--format": "format",
  "-f": "format",
  "--baseline": "baseline",
  "--write-baseline": "writeBaseline",
  "--fail-on": "failOn",
  "--files": "files",
  "--changed-since": "changedSince",
};

/** Parse argv strictly: unknown options, missing values and extra arguments are usage errors. */
export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    format: "json",
    failOn: "error",
    failOnGiven: false,
    files: [],
    fix: false,
    dryRun: false,
    help: false,
    version: false,
  };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") {
      args.help = true;
      continue;
    }
    if (a === "--fix") {
      args.fix = true;
      continue;
    }
    if (a === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (a === "--version" || a === "-v") {
      args.version = true;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      const key = VALUE_FLAGS[name];
      if (!key) throw new UsageError(`Unknown option: ${name}`);
      let value: string | undefined;
      if (eq > 0) value = a.slice(eq + 1);
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("-")) value = argv[++i];
      if (!value) throw new UsageError(`Option ${name} needs a value.`);
      if (key === "files") args.files.push(...value.split(",").map((f) => f.trim()).filter(Boolean));
      else args[key] = value;
      if (key === "failOn") args.failOnGiven = true;
      continue;
    }
    positional.push(a);
  }
  if (positional[0] === "help") args.help = true;
  else if (positional.length > 2) throw new UsageError(`Unexpected argument: ${positional[2]}`);
  args.command = positional[0];
  args.root = positional[1];
  return args;
}

const USAGE =
  `Usage: gdcorrect <${[...COMMANDS].join("|")}> <projectPath> [options]\n` +
  "       gdcorrect rules [projectPath]\n" +
  "Run 'gdcorrect --help' for commands, options and exit codes.";

const HELP = `gdcorrect: offline static correctness checks for Godot 4.x projects

Usage: gdcorrect <command> <projectPath> [options]

Commands:
  lint                  Lint GDScript files with the configured rules
  validate-scenes       Check .tscn files: resources, uids, node parents,
                        [connection] methods, and $Path/get_node literals
  validate-project      Check project.godot: main scene, autoloads, input map,
                        and input action names used in scripts
  validate-registries   Deep-validate .tres registries listed in registryDirs
  report                Run every check above and aggregate the results
  rules [projectPath]   List every rule id and its default severity, or the
                        effective settings from a project's config

Options:
  -f, --format <${FORMATS.join("|")}>   Output format (default: json)
      --baseline <file>             Report only findings not in this baseline
                                    (relative to the current directory)
      --write-baseline <file>       Record current findings as the baseline, exit 0
      --fail-on <${FAIL_ON.join("|")}>
                                    Lowest severity that fails the run (default: error)
      --files <a.gd,b.tscn>         check just these files (repeatable); paths
                                    resolve against the current directory or the
                                    project root. Scene checks also cover scenes
                                    that attach a given script
      --changed-since <git-ref>     check files changed since the ref, plus
                                    uncommitted and untracked files
      --fix                         lint only: apply machine-applicable fixes in place
                                    (findings in --baseline are left alone)
  -h, --help                        Show this help
  -v, --version                     Print the version

Exit codes:
  0  no findings at or above --fail-on
  1  findings at or above --fail-on
  2  usage, config, or tool error

Config: godot-correctness.config.json in the project root.
Docs:   https://github.com/TMHSDigital/godot-correctness-mcp`;

function render(res: CommandResult, format: Format): string {
  switch (format) {
    case "pretty":
      return renderPretty(res);
    case "sarif":
      return JSON.stringify(
        toSarif(res.findings, { projectRoot: res.root, version: readVersion() }),
        null,
        2,
      );
    case "github":
      return toGithubAnnotations(res.findings, { projectRoot: res.root });
    case "json":
      return JSON.stringify(res.payload, null, 2);
  }
}


/** `gdcorrect rules [projectPath]`: the rule catalogue, optionally with a project's effective config. */
function listRules(
  root: string | undefined,
  format: string,
  log: (s: string) => void,
  errOut: (s: string) => void,
): number {
  if (format !== "json" && format !== "pretty") {
    errOut("gdcorrect rules: use --format json or pretty.");
    return 2;
  }
  try {
    let cfg: ResolvedConfig | undefined;
    if (root) {
      requireDir(root);
      cfg = loadConfig(root);
    }
    const rules = effectiveRules(cfg);
    if (format === "json") {
      log(JSON.stringify({ root: root ?? null, godotVersion: cfg?.projectGodotVersion ?? null, rules }, null, 2));
      return 0;
    }
    const width = Math.max(...rules.map((r) => r.id.length));
    for (const r of rules) {
      const state = r.enabled ? r.severity.padEnd(7) : "off    ";
      log(`${r.id.padEnd(width)}  ${state}  ${r.description}`);
    }
    return 0;
  } catch (err) {
    errOut(`gdcorrect: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

type RunResult = CommandResult & { cmd: CommandPayload };

/**
 * `lint --fix`: apply the fixable findings not covered by the baseline (or,
 * with --dry-run, print them as a diff and stop), then re-lint the rewritten
 * files. Returns the updated result (and whether any file could not be
 * written), or "dry-run" when nothing more runs.
 */
async function fixStep(
  root: string,
  res: RunResult,
  baselineFile: BaselineFile | undefined,
  only: Set<string> | undefined,
  dryRun: boolean,
  log: (s: string) => void,
  errOut: (s: string) => void,
): Promise<{ res: RunResult; writeFailed: boolean } | "dry-run"> {
  // A baseline means "leave these alone": only fix findings it does not cover.
  const fixable = baselineFile ? applyBaseline(root, res.findings, baselineFile, only).newFindings : res.findings;
  const plan = planFixes(root, fixable);
  const applied = plan.reduce((n, p) => n + p.applied, 0);
  if (dryRun) {
    errOut(`gdcorrect: would apply ${applied} fix(es) in ${plan.length} file(s); nothing written.`);
    log(plan.map((p) => p.diff).join("").replace(/\n$/, ""));
    return "dry-run";
  }
  const { written, failed } = writeFixes(plan);
  for (const f of failed) errOut(`gdcorrect: could not write ${f.file}: ${f.error}`);
  const done = written.reduce((n, p) => n + p.applied, 0);
  errOut(`gdcorrect: applied ${done} fix(es) in ${written.length} file(s).`);
  if (written.length === 0) return { res, writeFailed: failed.length > 0 };
  // --fix is lint-only. Lint rules see one file at a time and the fixes only
  // edit the file they are in, so re-linting the rewritten files is enough.
  const changed = new Set(written.map((p) => p.file));
  const untouched = res.findings.filter((f) => !changed.has(f.file));
  const partial = await lintProject(root, undefined, { only: changed });
  const findings = [...untouched, ...partial.findings].sort(compareFindings);
  const lint = { ...(res.payload as ProjectLintResult), findings, ...severityCounts(findings) };
  return { res: commandResult(root, findings, { kind: "lint", payload: lint }), writeFailed: failed.length > 0 };
}

/**
 * The usage error for a parsed command line, or null when it is valid. Pure:
 * every flag-combination rule lives here, so they can be read and tested in
 * one place. (--help and --version are handled before this.)
 */
export function validateArgs(p: CliArgs): string | null {
  if (p.command === "rules") {
    // Strict CLI: flags that only apply to the check commands are an error here.
    const stray = [
      p.baseline !== undefined && "--baseline",
      p.writeBaseline !== undefined && "--write-baseline",
      p.failOnGiven && "--fail-on",
      p.files.length > 0 && "--files",
      p.changedSince !== undefined && "--changed-since",
      p.fix && "--fix",
      p.dryRun && "--dry-run",
    ].filter((s): s is string => typeof s === "string");
    return stray.length > 0
      ? `gdcorrect: ${stray.join(", ")} do${stray.length === 1 ? "es" : ""} not apply to the rules command.`
      : null;
  }
  if (!p.command || !COMMANDS.has(p.command) || !p.root) {
    return p.command && !COMMANDS.has(p.command) ? `gdcorrect: unknown command: ${p.command}
${USAGE}` : USAGE;
  }
  if (!isFormat(p.format)) return `Unknown format: ${p.format}. Use one of: ${FORMATS.join(", ")}.`;
  if (!isFailOn(p.failOn)) return `Unknown --fail-on level: ${p.failOn}. Use one of: ${FAIL_ON.join(", ")}.`;
  if (p.baseline !== undefined && p.writeBaseline !== undefined) {
    return "gdcorrect: use either --baseline or --write-baseline, not both.";
  }
  if (p.dryRun && !p.fix) return "gdcorrect: --dry-run only applies with --fix.";
  if (p.fix && (p.command !== "lint" || p.writeBaseline)) {
    return "gdcorrect: --fix only applies to the lint command (and not with --write-baseline).";
  }
  if ((p.files.length > 0 || p.changedSince !== undefined) && p.writeBaseline) {
    return "gdcorrect: --write-baseline records the whole project; drop --files/--changed-since.";
  }
  return null;
}

/**
 * Exit code: 0 when no finding is at or above --fail-on (default: error), 1
 * when one is, 2 on usage, config, or tool failure.
 */
export async function runCli(
  argv: string[],
  log: (s: string) => void = console.log,
  errOut: (s: string) => void = console.error,
): Promise<number> {
  let parsed: CliArgs;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    errOut(`gdcorrect: ${err.message}\n${USAGE}`);
    return 2;
  }
  const { command, root, format, baseline, writeBaseline: writeTo, failOn } = parsed;
  if (parsed.help) {
    log(HELP);
    return 0;
  }
  if (parsed.version) {
    log(readVersion());
    return 0;
  }
  const problem = validateArgs(parsed);
  if (problem) {
    errOut(problem);
    return 2;
  }
  if (command === "rules") return listRules(root, format, log, errOut);
  // validateArgs guarantees all three; this only narrows the types.
  if (!command || !root || !isFormat(format) || !isFailOn(failOn)) return 2;
  try {
    requireDir(root);
    const cfg = loadConfig(root);
    const narrowCommand = NARROW_COMMAND[command]!;
    let scope: CheckScope | undefined;
    let only: Set<string> | undefined;
    const n = narrowScope(root, cfg, narrowCommand, { files: parsed.files, changedSince: parsed.changedSince });
    if (n) {
      for (const i of n.ignored) errOut(`gdcorrect: ignoring --files '${i.path}': ${i.reason}.`);
      if (!n.scope) {
        errOut(`gdcorrect: ${noMatchMessage(narrowCommand, "--files")}`);
        return 2;
      }
      scope = n.scope;
      only = checkedFiles(root, cfg, scope, narrowCommand);
    }
    let res = await runCommand(command, root, cfg, scope);
    const baselineFile = baseline ? readBaseline(baseline) : undefined;
    let writeFailed = false;
    if (parsed.fix) {
      const fixed = await fixStep(root, res, baselineFile, only, parsed.dryRun, log, errOut);
      if (fixed === "dry-run") return 0;
      res = fixed.res;
      writeFailed = fixed.writeFailed;
    }
    if (writeTo) {
      const b = createBaseline(root, res.findings);
      writeBaseline(writeTo, b);
      errOut(`gdcorrect: wrote ${res.findings.length} finding(s) to baseline ${writeTo}.`);
      return 0;
    }
    if (baselineFile) {
      // Same shape as without a baseline, and as the MCP tools return.
      const r = applyBaselineToPayload(root, res.cmd, res.findings, baselineFile, only);
      res = { ...res, findings: r.findings, payload: r.payload };
      errOut(
        `gdcorrect: ${r.baselined} finding(s) matched the baseline` +
          (r.stale ? `; ${r.stale} baseline entr${r.stale === 1 ? "y is" : "ies are"} stale (fixed) and can be removed by rewriting it.` : "."),
      );
    }
    log(render(res, format));
    if (writeFailed) return 2;
    return fails(res.findings, failOn) ? 1 : 0;
  } catch (err) {
    errOut(`gdcorrect: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) {
  // Set exitCode and let the process end on its own: calling process.exit()
  // right after web-tree-sitter has run can trip a libuv handle-closing
  // assertion on Windows and exit 127 instead of 0/1/2.
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 2;
    },
  );
}
