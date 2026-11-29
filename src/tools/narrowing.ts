import { z } from "zod";
import type { ResolvedConfig } from "../lint/config.js";
import { checkedFiles, narrowScope, noMatchMessage, type CheckScope, type IgnoredPath, type NarrowCommand } from "../project/narrow.js";

export const NARROW_ARGS = {
  files: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Check only these files (absolute, or relative to the project root). Scene checks also cover scenes " +
        "that attach a given script; project.godot checks run only when project.godot is listed.",
    ),
  changedSince: z
    .string()
    .min(1)
    .optional()
    .describe("Check only files changed since this git ref, plus uncommitted and untracked files."),
};

export interface Narrowed {
  scope?: CheckScope;
  /** Files the baseline counts stale entries for (undefined: the whole project). */
  baselineScope?: Set<string>;
  /** Extra payload fields: the given files that were ignored, and why. */
  extra: { ignoredFiles?: IgnoredPath[] };
}

/** Resolve the MCP `files` / `changedSince` arguments; throws when every given file was ignored. */
export function narrowArgs(
  root: string,
  cfg: ResolvedConfig,
  command: NarrowCommand,
  args: { files?: string[]; changedSince?: string },
): Narrowed {
  const n = narrowScope(root, cfg, command, args);
  if (!n) return { extra: {} };
  if (!n.scope) {
    const detail = n.ignored.map((i) => `${i.path}: ${i.reason}`).join("; ");
    throw new Error(`${noMatchMessage(command, "'files'")} (${detail})`);
  }
  return {
    scope: n.scope,
    baselineScope: checkedFiles(root, cfg, n.scope, command),
    extra: n.ignored.length > 0 ? { ignoredFiles: n.ignored } : {},
  };
}
