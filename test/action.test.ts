import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8");

describe("GitHub Action (#125)", () => {
  const action = read("action.yml");
  const inputs = [...action.split("\noutputs:")[0]!.split("\ninputs:")[1]!.matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]!);

  it("documents every input in the README", () => {
    expect(inputs).toEqual([
      "command", "path", "fail-on", "format", "baseline", "files", "changed-since",
      "sarif", "sarif-file", "node-version", "package",
    ]);
    const readme = read("README.md");
    for (const name of inputs) expect(readme).toContain(`\`${name}\``);
  });

  it("pins third-party actions to commit SHAs", () => {
    const uses = [...action.matchAll(/uses: (\S+)/g)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it("runs the npm version matching its own package.json by default", () => {
    expect(action).toContain('pkg="@tmhs/godot-correctness-mcp@$(node -p "require(process.argv[1]).version" "$GITHUB_ACTION_PATH/package.json")"');
  });
});
