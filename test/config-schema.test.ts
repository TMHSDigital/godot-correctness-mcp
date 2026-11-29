import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_RULES } from "../src/lint/catalog.js";
import { configSchema } from "../src/lint/config.js";
import { CONFIG_SCHEMA_URL, configJsonSchema } from "../src/lint/config-schema.js";

const read = (rel: string): any => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8"));

describe("config JSON Schema (#124)", () => {
  it("matches the committed schema/config.schema.json (run `npm run generate:schema` to refresh)", () => {
    expect(read("schema/config.schema.json")).toEqual(configJsonSchema());
  });

  it("covers every config key the loader accepts and every rule id", () => {
    const schema = configJsonSchema() as any;
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(configSchema.shape).sort());
    expect(Object.keys(schema.properties.rules.properties)).toEqual(ALL_RULES.map((r) => r.id));
  });

  it("the example config points at the schema and only uses known keys and rules", () => {
    const example = read("godot-correctness.config.example.json");
    const schema = configJsonSchema() as any;
    expect(example.$schema).toBe(CONFIG_SCHEMA_URL);
    expect(configSchema.safeParse(example).success).toBe(true);
    for (const id of Object.keys(example.rules)) expect(schema.properties.rules.properties[id]).toBeDefined();
  });

  it("ships in the npm package", () => {
    expect(read("package.json").files).toContain("schema");
  });
});
