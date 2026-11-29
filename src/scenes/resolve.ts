import { sectionsOfKind, type GodotFile } from "../godot/text-format.js";
import type { ResolvedConfig } from "../lint/config.js";
import { runMemo, tryReadSource } from "../project/files.js";
import { existsInProject, resolveResPath } from "./paths.js";
import { buildUidIndex, normalizeResPath, type UidIndex } from "./uids.js";

/**
 * The uid index, built on first use and shared by every check in the run. It
 * deliberately ignores `exclude`, since references into excluded folders
 * (e.g. addons/) are still valid targets. Files are read through the per-run
 * cache, so scenes read here are not read again when validated.
 */
export function lazyUidIndex(root: string, cfg: ResolvedConfig): () => UidIndex {
  return () =>
    runMemo(root, cfg, "uidIndex", () => buildUidIndex(root, () => false, (f) => tryReadSource(root, cfg, f)));
}

/**
 * How Godot 4.4+ resolves a reference that may carry a `path` and/or a `uid`:
 * by uid first, falling back to the path.
 *
 * - `ok`: loads `loads` (path and uid, if both given, agree)
 * - `path-stale`: the path is missing but the uid resolves, so `loads` is the uid's file
 * - `uid-mismatch`: both exist but name different files; Godot loads the uid's file
 * - `uid-unknown`: uid-only reference whose uid matches nothing in the project
 * - `missing`: resolves to no existing file
 * - `unresolvable`: no path or uid we can check statically (e.g. `user://`)
 */
export interface RefResolution {
  status: "ok" | "path-stale" | "uid-mismatch" | "uid-unknown" | "missing" | "unresolvable";
  /** Absolute path Godot would load, when it resolves to an existing file. */
  loads: string | null;
  /** res:// target of the uid, when the uid is known. */
  uidTarget?: string;
}

export function resolveReference(
  root: string,
  path: string | undefined,
  uid: string | undefined,
  uids: () => UidIndex,
): RefResolution {
  const abs = path ? resolveResPath(root, path) : null;
  const pathOk = existsInProject(root, abs);
  if (!uid) {
    if (!abs) return { status: "unresolvable", loads: null };
    return pathOk ? { status: "ok", loads: abs } : { status: "missing", loads: null };
  }

  const target = uids().get(uid);
  const targetAbs = target ? resolveResPath(root, target) : null;
  const targetOk = existsInProject(root, targetAbs);

  if (path && abs) {
    if (!pathOk) {
      return targetOk
        ? { status: "path-stale", loads: targetAbs, uidTarget: target }
        : { status: "missing", loads: null, uidTarget: target };
    }
    if (target && targetOk && normalizeResPath(target) !== normalizeResPath(path)) {
      return { status: "uid-mismatch", loads: targetAbs, uidTarget: target };
    }
    return { status: "ok", loads: abs, uidTarget: target };
  }
  if (!target) return { status: "uid-unknown", loads: null };
  return targetOk ? { status: "ok", loads: targetAbs, uidTarget: target } : { status: "missing", loads: null, uidTarget: target };
}

/**
 * The script each `[ext_resource]` of a scene loads, by ext id: absolute paths
 * resolved the way Godot does (uid first, then path), so a stale `path` with a
 * valid `uid` still maps to the script Godot loads. Unresolvable entries and
 * non-scripts are left out.
 */
export function extResourceScripts(root: string, cfg: ResolvedConfig, file: GodotFile): Map<string, string> {
  const uids = lazyUidIndex(root, cfg);
  const out = new Map<string, string>();
  for (const s of sectionsOfKind(file, "ext_resource")) {
    const id = s.attributes["id"]?.string ?? s.attributes["id"]?.raw;
    if (!id) continue;
    const path = s.attributes["path"]?.string;
    const uidAttr = s.attributes["uid"]?.string;
    const uid = uidAttr?.startsWith("uid://") ? uidAttr : undefined;
    const isScript = s.attributes["type"]?.string === "Script" || !!path?.endsWith(".gd");
    if (!isScript) continue;
    const r = resolveReference(root, path, uid, uids);
    if (r.loads?.endsWith(".gd")) out.set(id, r.loads);
  }
  return out;
}
