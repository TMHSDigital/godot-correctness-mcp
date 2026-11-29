import { calleeName, walk } from "../../gdscript/ast.js";
import type { RawFinding, Rule } from "../types.js";

const PATH_FNS = new Set([
  "get_node",
  "get_node_or_null",
  "has_node",
  "find_child",
  "get_node_and_resource",
  "NodePath",
]);

/**
 * Flags string-literal node paths (rename-fragile). No auto-fix: rewriting
 * `get_node("A/B")` to `$A/B` keeps the same hard-coded path, so it would not
 * address what the rule reports.
 */
export const stringlyNodepath: Rule = {
  id: "stringly-nodepath",
  description: "String-literal node path passed to a node lookup or NodePath().",
  defaultSeverity: "info",
  check(ctx) {
    const out: RawFinding[] = [];
    for (const n of walk(ctx.root)) {
      if (n.type !== "call" && n.type !== "attribute_call") continue;
      const callee = calleeName(n, ctx.source);
      if (!callee || !PATH_FNS.has(callee)) continue;
      const first = n.childForFieldName("arguments")?.namedChild(0);
      if (first && first.type === "string") {
        out.push({
          node: first,
          message: "String node path is rename-fragile; a renamed node breaks it silently at runtime.",
          suggestion: "Prefer an @export var of type Node or NodePath (the editor updates it when nodes are renamed or moved), or a %UniqueName node (survives moves).",
        });
      }
    }
    return out;
  },
};
