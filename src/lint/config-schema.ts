import { PINNED_GODOT_VERSIONS } from "../capabilities.js";
import { ALL_RULES } from "./catalog.js";
import { CONFIG_FILENAME } from "./config.js";

/** Where the published schema lives, for `$schema` pointers. */
export const CONFIG_SCHEMA_URL =
  "https://unpkg.com/@tmhs/godot-correctness-mcp/schema/config.schema.json";

const SEVERITY = { type: "string", enum: ["error", "warning", "info"] } as const;

/** Options each rule reads, when known; other rules take no options. */
function optionsSchemaFor(id: string): Record<string, unknown> {
  if (id === "removed-api-usage") {
    const version = { type: "string", enum: [...PINNED_GODOT_VERSIONS] };
    return {
      type: "object",
      properties: {
        targetVersion: {
          ...version,
          description: "Godot version to check against (default: the version project.godot declares).",
        },
        fromVersion: {
          ...version,
          description: "Version the project is migrating from (default: the pinned version before the target).",
        },
      },
      additionalProperties: false,
    };
  }
  return { type: "object", description: "Per-rule options (this rule reads none today)." };
}

/**
 * JSON Schema (draft 2020-12) for godot-correctness.config.json, built from
 * the rule catalogue so rule ids and their options autocomplete in editors.
 * `npm run generate:schema` writes it to schema/config.schema.json; a test
 * fails when the committed file drifts.
 */
export function configJsonSchema(): Record<string, unknown> {
  const ruleProps = Object.fromEntries(
    ALL_RULES.map((r) => [
      r.id,
      {
        type: "object",
        description: `${r.description} Default severity: ${r.defaultSeverity}.`,
        properties: {
          enabled: { type: "boolean", description: "Turn the rule off with false (default true)." },
          severity: { ...SEVERITY, description: "Override the rule's severity." },
          options: optionsSchemaFor(r.id),
        },
        additionalProperties: false,
      },
    ]),
  );
  const globs = (description: string) => ({ type: "array", items: { type: "string" }, description });
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: CONFIG_SCHEMA_URL,
    title: CONFIG_FILENAME,
    description: "Configuration for gdcorrect / godot-correctness-mcp. Every field is optional.",
    type: "object",
    properties: {
      $schema: { type: "string", description: "JSON Schema pointer for editors; ignored." },
      $comment: { type: "string", description: "Free-form comment; ignored." },
      include: globs('Globs (relative to the project root) of scripts to check. Default ["**/*.gd"].'),
      exclude: globs('Globs to skip. Default ["**/.godot/**"].'),
      rules: {
        type: "object",
        description: "Per-rule settings, keyed by rule id.",
        properties: ruleProps,
        additionalProperties: false,
      },
      registryDirs: globs("Directories of data-driven .tres registries to deep-validate (res:// prefix accepted)."),
      pathPropertyPatterns: globs("Property-name globs whose string values are treated as resource paths."),
    },
    additionalProperties: false,
  };
}
