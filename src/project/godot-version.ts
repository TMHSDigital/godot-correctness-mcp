import { PINNED_GODOT_VERSIONS, type GodotVersion } from "../capabilities.js";
import { parseGodotFile } from "../godot/text-format.js";

const versionKey = (v: string): number[] => v.split(".").map(Number);
const compareVersions = (a: string, b: string): number => {
  const [x, y] = [versionKey(a), versionKey(b)];
  return (x[0]! - y[0]!) || (x[1]! - y[1]!);
};

/**
 * The Godot version declared in project.godot contents
 * (`[application] config/features=PackedStringArray("4.5", "Forward Plus")`),
 * or null when there is no version feature.
 */
export function godotVersionFromProjectSource(source: string): string | null {
  let raw: string | undefined;
  try {
    const file = parseGodotFile(source);
    raw = file.sections.find((s) => s.kind === "application")?.properties["config/features"]?.raw;
  } catch {
    return null;
  }
  const versions = [...(raw ?? "").matchAll(/"(\d+\.\d+)"/g)].map((m) => m[1]!);
  return versions.sort(compareVersions).at(-1) ?? null;
}

/**
 * The pinned symbol-DB version to check a project against: the newest pinned
 * version that is not newer than the project's. Null when the project
 * declares no version, predates every pinned version, or declares another
 * major version (a Godot 5 project is not checked against Godot 4 data).
 */
export function pinnedVersionFor(projectVersion: string | null): GodotVersion | null {
  if (!projectVersion) return null;
  if (versionKey(projectVersion)[0] !== versionKey(PINNED_GODOT_VERSIONS[0])[0]) return null;
  const ok = PINNED_GODOT_VERSIONS.filter((v) => compareVersions(v, projectVersion) <= 0);
  return ok.at(-1) ?? null;
}

/**
 * Why the API data used for a project differs from the version it declares,
 * or null when they match (or the project declares no version).
 */
export function apiVersionNote(projectVersion: string | null): string | null {
  if (!projectVersion) return null;
  const used = pinnedVersionFor(projectVersion);
  const newest = PINNED_GODOT_VERSIONS.at(-1)!;
  if (used === projectVersion) return null;
  if (used === null) {
    return `project.godot declares Godot ${projectVersion}, which has no API data (bundled: ${PINNED_GODOT_VERSIONS.join(", ")}); removed-api-usage is skipped.`;
  }
  return compareVersions(projectVersion, newest) > 0
    ? `project.godot declares Godot ${projectVersion}, newer than the newest bundled API data; API checks use ${used}.`
    : `project.godot declares Godot ${projectVersion}, which has no bundled API data; API checks use ${used}.`;
}
