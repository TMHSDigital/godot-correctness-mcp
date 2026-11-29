import { codeLines } from "../gdscript/comments.js";
import { applySuppressions } from "../lint/suppressions.js";
import type { SceneRuleId } from "../lint/catalog.js";
import type { Finding } from "../lint/types.js";
import type { ResolvedConfig } from "../lint/config.js";
import { readSource, scriptFiles } from "../project/files.js";

/**
 * Input/InputEvent/InputMap calls whose string-literal arguments name input
 * actions. `InputMap.has_action` is deliberately absent: it is how code checks
 * for an action that may not exist.
 */
const ACTION_CALL_RE =
  /\b(is_action_pressed|is_action_just_pressed|is_action_just_released|is_action_released|is_action|get_action_strength|get_action_raw_strength|action_press|action_release|get_axis|get_vector)\s*\(([^()]*)\)/g;
const ACTION_CALL_TEST_RE = new RegExp(ACTION_CALL_RE.source);

/** Whether a line of code (comment already stripped) calls an input-action API. */
export function hasInputActionCall(code: string): boolean {
  return ACTION_CALL_TEST_RE.test(code);
}

/** An argument that is exactly one string (or StringName) literal. */
const WHOLE_STRING_ARG_RE = /^\s*&?"((?:[^"\\]|\\.)*)"\s*$/;

/**
 * Split an argument list on top-level commas, keeping each argument's offset.
 * (The call regex already excludes nested parentheses; this only has to skip
 * commas inside strings and brackets.)
 */
function splitArgs(args: string): { text: string; offset: number }[] {
  const out: { text: string; offset: number }[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push({ text: args.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  out.push({ text: args.slice(start), offset: start });
  return out;
}

/** Whether a name is one of Godot's built-in `ui_*` actions. */
function isBuiltinAction(name: string): boolean {
  return name.startsWith("ui_");
}

/**
 * Flag string-literal action names used in GDScript that are not defined in
 * project.godot's [input] section (and are not built-in ui_* actions). A typo
 * here fails silently at runtime: the action simply never fires.
 */
export function checkInputActionUsage(
  root: string,
  definedActions: Set<string>,
  cfg: ResolvedConfig,
  /** Limit the check to these root-relative scripts (a narrowed run). */
  only?: Set<string>,
): Finding[] {
  const findings: Finding[] = [];
  for (const { full, rel } of scriptFiles(root, cfg)) {
    if (only && !only.has(rel)) continue;
    const source = readSource(root, cfg, full);
    const fileFindings: Finding[] = [];
    codeLines(source).forEach((code, i) => {
      if (!code.includes("action") && !code.includes("get_axis") && !code.includes("get_vector")) return;
      for (const call of code.matchAll(ACTION_CALL_RE)) {
        const argsStart = call.index! + call[0].indexOf("(") + 1;
        // Only arguments that are entirely a string literal name an action;
        // `prefix + "_jump"` or `"p%d_jump" % n` are built at runtime.
        for (const arg of splitArgs(call[2]!)) {
          const m = WHOLE_STRING_ARG_RE.exec(arg.text);
          if (!m) continue;
          const name = m[1]!;
          if (name === "" || definedActions.has(name) || isBuiltinAction(name)) continue;
          const quoteAt = arg.text.search(/&?"/);
          fileFindings.push({
            file: rel,
            line: i + 1,
            col: argsStart + arg.offset + quoteAt + 1,
            ruleId: "project-input-action-undefined" satisfies SceneRuleId,
            severity: "warning",
            message: `Input action "${name}" is not defined in project.godot [input].`,
            suggestion: "Fix the action name or add the action in Project Settings > Input Map.",
          });
        }
      }
    });
    findings.push(...applySuppressions(rel, source, fileFindings, false));
  }
  return findings;
}
