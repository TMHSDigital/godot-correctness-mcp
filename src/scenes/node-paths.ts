import type { Node } from "web-tree-sitter";
import { calleeName, findAll, text } from "../gdscript/ast.js";
import { parseGDScript } from "../gdscript/parser.js";
import { relative } from "node:path";
import { parseGodotFile } from "../godot/text-format.js";
import { applyRuleConfig, loadConfig, type ResolvedConfig } from "../lint/config.js";
import { applySuppressions } from "../lint/suppressions.js";
import type { SceneRuleId } from "../lint/catalog.js";
import type { Finding } from "../lint/types.js";
import { projectFiles, readSource, runMemo, scriptFiles } from "../project/files.js";
import type { CheckScope } from "../project/narrow.js";
import { toPosix } from "../project/walk.js";
import { nodeTree, type SceneNode } from "./scene-graph.js";
import { extResourceScripts } from "./resolve.js";

/** A literal node path used by a script: `$A/B`, `$"A/B"`, or `get_node("A/B")`. */
interface PathUse {
  path: string;
  line: number;
  col: number;
}

/** What one scene knows about the children of a node a script is attached to. */
type SceneView =
  | { kind: "unknown" } // children come from another scene (instanced/inherited)
  | { kind: "known"; scene: string; nodes: Map<string, SceneNode>; base: string };

const NODE_LOOKUPS = new Set(["get_node", "get_node_or_null"]);

function unquote(s: string): string {
  return s.length >= 2 && (s[0] === '"' || s[0] === "'") ? s.slice(1, -1) : s;
}

function insideInnerClass(n: Node): boolean {
  for (let p = n.parent; p; p = p.parent) if (p.type === "class_definition") return true;
  return false;
}

/** Scripts that may contain a literal node path (`$Name`, `$"A/B"`, `get_node(`). */
const MAY_USE_PATHS = /\$["'A-Za-z_%]|get_node(?:_or_null)?\s*\(/;

/**
 * Literal relative node paths in a script (absolute, `..`, and `%Unique` paths
 * are skipped). `root` must be a tree's root node: candidates come from the
 * shared per-tree index rather than a full walk.
 */
export function pathUses(root: Node, source: string): PathUse[] {
  const out: PathUse[] = [];
  const add = (raw: string, n: Node): void => {
    const path = raw.replace(/^\.\//, "");
    if (!path || path.startsWith("/") || path.startsWith("..") || path.includes("%")) return;
    if (path.includes(":")) return; // property subpaths like "Sprite:modulate"
    out.push({ path, line: n.startPosition.row + 1, col: n.startPosition.column + 1 });
  };
  // Document (pre-order) order: by start, outer node first.
  const candidates = [...findAll(root, "get_node"), ...findAll(root, "call")].sort(
    (a, b) => a.startIndex - b.startIndex || b.endIndex - a.endIndex,
  );
  for (const n of candidates) {
    // Only the top-level class body is attached to the scene node; paths in an
    // inner class refer to that class instance's own children.
    if ((n.type === "get_node" || n.type === "call") && insideInnerClass(n)) continue;
    if (n.type === "get_node") {
      const t = text(n, source);
      if (t.startsWith("$")) add(unquote(t.slice(1)), n);
    } else if (n.type === "call" && NODE_LOOKUPS.has(calleeName(n, source) ?? "")) {
      const arg = n.childForFieldName("arguments")?.namedChild(0) ?? n.namedChild(1)?.namedChild(0);
      if (arg?.type === "string") add(unquote(text(arg, source)), arg);
    }
  }
  return out;
}

/** Path uses per script for this run, filled by the lint pass in `report` so scripts are parsed once. */
function pathUseCache(root: string, cfg: ResolvedConfig): Map<string, PathUse[]> {
  return runMemo(root, cfg, "pathUses", () => new Map<string, PathUse[]>());
}

/** Record a script's path uses from a tree another pass already parsed. */
export function rememberPathUses(root: string, cfg: ResolvedConfig, full: string, source: string, tree: Node): void {
  pathUseCache(root, cfg).set(full, MAY_USE_PATHS.test(source) ? pathUses(tree, source) : []);
}

async function scriptPathUses(root: string, cfg: ResolvedConfig, full: string, source: string): Promise<PathUse[]> {
  const cache = pathUseCache(root, cfg);
  let uses = cache.get(full);
  if (uses) return uses;
  if (!MAY_USE_PATHS.test(source)) uses = [];
  else {
    const tree = await parseGDScript(source);
    try {
      uses = pathUses(tree.rootNode, source);
    } finally {
      tree.delete();
    }
  }
  cache.set(full, uses);
  return uses;
}

/** For every script, how each scene that attaches it sees that node's subtree. */
function scriptViews(root: string, cfg: ResolvedConfig): Map<string, SceneView[]> {
  const views = new Map<string, SceneView[]>();
  for (const { full, rel } of projectFiles(root, cfg, ".tscn")) {
    const file = parseGodotFile(readSource(root, cfg, full));
    // Resolved like Godot (uid first), so a stale path with a valid uid still counts.
    const scripts = new Map<string, string>();
    for (const [id, abs] of extResourceScripts(root, cfg, file)) scripts.set(id, `res://${toPosix(relative(root, abs))}`);
    const nodes = nodeTree(file);
    for (const node of nodes.values()) {
      const script = node.section.properties["script"];
      if (script?.kind !== "extResource" || !script.ref) continue;
      const resPath = scripts.get(script.ref);
      if (!resPath) continue;
      const list = views.get(resPath) ?? [];
      list.push(node.instanced ? { kind: "unknown" } : { kind: "known", scene: rel, nodes, base: node.path });
      views.set(resPath, list);
    }
  }
  return views;
}

/** Whether `rel` (relative to `base`) exists, or can't be known (crosses an instanced node). */
function resolve(view: Extract<SceneView, { kind: "known" }>, rel: string): "found" | "missing" | "unknown" {
  let cur = view.base;
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (view.nodes.get(cur)?.instanced) return "unknown"; // children defined in another scene
    cur = cur === "." ? seg : `${cur}/${seg}`;
    if (!view.nodes.has(cur)) return "missing";
  }
  return "found";
}

/**
 * scene-node-path-missing: a literal `$A/B` / `get_node("A/B")` in a script
 * that resolves in none of the scenes the script is attached to. Only reported
 * when every attaching scene is fully known (no instanced/inherited subtrees on
 * the path), so runtime-added and instanced children are never guessed at.
 */
export async function validateNodePaths(root: string, config?: ResolvedConfig, scope?: CheckScope): Promise<Finding[]> {
  const cfg = config ?? loadConfig(root);
  const views = scriptViews(root, cfg);
  if (views.size === 0) return [];

  const findings: Finding[] = [];
  for (const { full, rel } of scriptFiles(root, cfg)) {
    if (scope && !scope.nodePathScripts.has(rel)) continue;
    const sceneViews = views.get(`res://${rel}`);
    if (!sceneViews || sceneViews.some((v) => v.kind === "unknown")) continue;
    const source = readSource(root, cfg, full);
    const fileFindings: Finding[] = [];
    for (const use of await scriptPathUses(root, cfg, full, source)) {
      const results = sceneViews.map((v) => (v.kind === "known" ? resolve(v, use.path) : "unknown"));
      if (!results.every((r) => r === "missing")) continue;
      const scenes = sceneViews.map((v) => (v.kind === "known" ? v.scene : "?")).join(", ");
      fileFindings.push({
        file: rel,
        line: use.line,
        col: use.col,
        ruleId: "scene-node-path-missing" satisfies SceneRuleId,
        severity: "warning",
        message: `Node path "${use.path}" does not exist under this script's node in ${scenes}.`,
        suggestion: "Fix the path, rename the node, or (if the node is added at runtime) suppress with # gdcorrect-ignore[scene-node-path-missing].",
      });
    }
    if (fileFindings.length === 0) continue;
    findings.push(...applySuppressions(rel, source, fileFindings, false));
  }
  return applyRuleConfig(findings, cfg);
}
