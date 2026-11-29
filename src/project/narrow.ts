import picomatch from "picomatch";
import { parseGodotFile, sectionsOfKind } from "../godot/text-format.js";
import type { ResolvedConfig } from "../lint/config.js";
import { changedSince, resolveProjectPaths } from "./changed.js";
import { projectFiles, readSource, scriptFiles } from "./files.js";

/**
 * Which files a narrowed run (`--files` / `--changed-since`, or the MCP
 * `files` / `changedSince` arguments) checks, per kind of check. Undefined
 * scope means the whole project.
 */
export interface CheckScope {
  /** Scripts to lint. */
  lint: Set<string>;
  /** Scenes whose structure is checked: those in the set plus scenes attaching a changed script. */
  scenes: Set<string>;
  /** Scripts whose node paths are checked: changed scripts plus scripts attached to checked scenes. */
  nodePathScripts: Set<string>;
  /** Scripts checked for undefined input actions (every script when project.godot changed). */
  actionScripts: Set<string> | "all";
  /** Whether project.godot's own checks run (main scene, autoloads, input map). */
  projectConfig: boolean;
  /** Registry resources to validate. */
  registries: Set<string>;
}

/** The command (or tool) a narrowed run is for; decides which paths are relevant. */
export type NarrowCommand = "lint" | "scenes" | "project" | "registries" | "report";

export interface NarrowRequest {
  files?: string[];
  changedSince?: string;
}

export interface IgnoredPath {
  path: string;
  reason: string;
}

/** Scene -> scripts it attaches (root-relative), from ext_resource paths. */
function sceneScripts(root: string, cfg: ResolvedConfig): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const { full, rel } of projectFiles(root, cfg, ".tscn")) {
    const scripts = new Set<string>();
    for (const s of sectionsOfKind(parseGodotFile(readSource(root, cfg, full)), "ext_resource")) {
      const path = s.attributes["path"]?.string;
      if (path?.startsWith("res://") && path.endsWith(".gd")) scripts.add(path.slice("res://".length).replace(/^\.\//, ""));
    }
    out.set(rel, scripts);
  }
  return out;
}

/** Whether a root-relative path is something `command` checks. */
function relevance(root: string, cfg: ResolvedConfig, command: NarrowCommand): (rel: string) => string | null {
  const scripts = new Set(scriptFiles(root, cfg).map((f) => f.rel));
  const scenes = new Set(projectFiles(root, cfg, ".tscn").map((f) => f.rel));
  const inRegistry = picomatch(cfg.registryDirs.map((d) => `${d.replace(/^res:\/\//, "").replace(/\/+$/, "")}/**/*.tres`), {
    dot: true,
  });
  const wants = {
    script: command !== "registries",
    scene: command === "scenes" || command === "report",
    project: command === "project" || command === "report",
    registry: command === "registries" || command === "report",
  };
  return (rel) => {
    if (wants.script && scripts.has(rel)) return null;
    if (wants.scene && scenes.has(rel)) return null;
    if (wants.project && rel === "project.godot") return null;
    if (wants.registry && cfg.registryDirs.length > 0 && inRegistry(rel)) return null;
    if (rel.endsWith(".gd") && wants.script) return "excluded by the include/exclude config";
    return command === "lint" ? "not a .gd script" : "not a file this command checks";
  };
}

/**
 * Resolve `files` / `changedSince` to a check scope. Returns null when the run
 * is not narrowed. `ignored` lists the given `files` that were dropped and why.
 * `scope` is null when `files` were given (without `changedSince`) and none
 * is relevant: callers report that as an error rather than a clean run.
 */
export function narrowScope(
  root: string,
  cfg: ResolvedConfig,
  command: NarrowCommand,
  req: NarrowRequest,
): { scope: CheckScope | null; ignored: IgnoredPath[] } | null {
  const files = req.files ?? [];
  if (files.length === 0 && req.changedSince === undefined) return null;
  const ignored: IgnoredPath[] = [];
  const only = new Set<string>();
  if (files.length > 0) {
    const resolved = resolveProjectPaths(root, files);
    for (const d of resolved.dropped) ignored.push({ path: d.path, reason: d.reason });
    const why = relevance(root, cfg, command);
    for (const k of resolved.kept) {
      const reason = why(k.rel);
      if (reason) ignored.push({ path: k.path, reason });
      else only.add(k.rel);
    }
    // With changedSince the changed files can still give the run something to check.
    if (only.size === 0 && req.changedSince === undefined) return { scope: null, ignored };
  }
  if (req.changedSince !== undefined) for (const p of changedSince(root, req.changedSince)) only.add(p);
  return { scope: scopeFor(root, cfg, only), ignored };
}

/** The error for a narrowed run whose `files` all were ignored. */
export function noMatchMessage(command: NarrowCommand, flag: string): string {
  return command === "lint"
    ? `none of the ${flag} paths match an included script.`
    : `none of the ${flag} paths match a file this command checks.`;
}

/** Expand a set of changed root-relative paths into what each check covers. */
export function scopeFor(root: string, cfg: ResolvedConfig, only: Set<string>): CheckScope {
  const scripts = new Set([...only].filter((p) => p.endsWith(".gd")));
  const projectConfig = only.has("project.godot");
  const scope: CheckScope = {
    lint: scripts,
    scenes: new Set(),
    nodePathScripts: new Set(scripts),
    actionScripts: projectConfig ? "all" : scripts,
    projectConfig,
    registries: new Set([...only].filter((p) => p.endsWith(".tres"))),
  };
  for (const [scene, attached] of sceneScripts(root, cfg)) {
    const touched = only.has(scene) || [...attached].some((s) => scripts.has(s));
    if (!touched) continue;
    scope.scenes.add(scene);
    for (const s of attached) scope.nodePathScripts.add(s);
  }
  return scope;
}

/**
 * Every file a narrowed `command` can report on: the baseline counts entries
 * for other files as out of scope rather than stale.
 */
export function checkedFiles(root: string, cfg: ResolvedConfig, scope: CheckScope, command: NarrowCommand): Set<string> {
  const out = new Set<string>();
  const add = (xs: Iterable<string>): void => {
    for (const x of xs) out.add(x);
  };
  if (command === "lint" || command === "report") add(scope.lint);
  if (command === "scenes" || command === "report") {
    add(scope.scenes);
    add(scope.nodePathScripts);
  }
  if (command === "project" || command === "report") {
    add(scope.actionScripts === "all" ? scriptFiles(root, cfg).map((f) => f.rel) : scope.actionScripts);
    if (scope.projectConfig) out.add("project.godot");
  }
  if (command === "registries" || command === "report") add(scope.registries);
  return out;
}
