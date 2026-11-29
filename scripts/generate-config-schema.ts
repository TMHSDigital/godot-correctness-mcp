/**
 * Regenerate schema/config.schema.json from the rule catalogue.
 * Usage: npm run generate:schema   (test/config-schema.test.ts fails when it is stale)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configJsonSchema } from "../src/lint/config-schema.js";

const out = fileURLToPath(new URL("../schema/config.schema.json", import.meta.url));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(configJsonSchema(), null, 2)}\n`);
console.log("Wrote schema/config.schema.json");
