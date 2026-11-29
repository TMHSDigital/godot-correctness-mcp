import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import { resolveConfig } from "../src/lint/config.js";
import * as engine from "../src/lint/engine.js";
import { lintSource } from "../src/lint/engine.js";
import { applyFixes, unifiedDiff } from "../src/lint/fixes.js";
import { toSarif } from "../src/sarif.js";

const config = resolveConfig();
const tmp = mkdtempSync(join(tmpdir(), "gdc-fix-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Lint, apply every fix, and return the fixed source and the re-linted rule ids. */
async function roundTrip(source: string): Promise<{ fixed: string; after: string[] }> {
  const findings = await lintSource("x.gd", source, config);
  const fixed = applyFixes(source, findings).source;
  const after = (await lintSource("x.gd", fixed, config)).map((f) => f.ruleId);
  return { fixed, after };
}

describe("machine-applicable fixes", () => {
  it("missing-onready: adds @onready, leaves exported members alone", async () => {
    const src = "extends Node\n\nvar label: Label = $Label\n@export var other: Node = $Other\n";
    const { fixed, after } = await roundTrip(src);
    expect(fixed).toBe("extends Node\n\n@onready var label: Label = $Label\n@export var other: Node = $Other\n");
    // The exported member still warns, but no fix is offered for it.
    expect(after).toEqual(["missing-onready"]);
  });

  it("missing-onready: @onready above a comment is still seen", async () => {
    const src = "extends Node\n\n@onready\n# the player sprite\nvar a: Node = $A\n";
    const { fixed, after } = await roundTrip(src);
    expect(fixed).toBe(src);
    expect(after).toEqual([]);
  });

  it("missing-onready: @export_* variants and own-line @export have no fix", async () => {
    const src = "extends Node\n\n@export_range(0, 10) var a: Node = $A\n@export\nvar b: Node = $B\n";
    const findings = (await lintSource("x.gd", src, config)).filter((f) => f.ruleId === "missing-onready");
    expect(findings.map((f) => !!f.fix)).toEqual([false, false]);
    const { fixed } = await roundTrip(src);
    expect(fixed).toBe(src);
  });

  it("missing-onready: @export_group above a plain member still gets the fix", async () => {
    const src = 'extends Node\n\n@export_group("UI")\nvar label: Label = $Label\n';
    const { fixed, after } = await roundTrip(src);
    expect(fixed).toBe('extends Node\n\n@export_group("UI")\n@onready var label: Label = $Label\n');
    expect(after).toEqual([]);
  });

  it("stringly-nodepath: reports without a fix ($A/B is the same hard-coded path) (#109)", async () => {
    const src = 'extends Node\n\nfunc _ready() -> void:\n\tvar a: Node = get_node("A/B_2")\n\ta.show()\n';
    const findings = (await lintSource("x.gd", src, config)).filter((f) => f.ruleId === "stringly-nodepath");
    expect(findings).toHaveLength(1);
    expect(findings[0]!.fix).toBeUndefined();
    expect((await roundTrip(src)).fixed).toBe(src);
  });

  it("gdcorrect lint --fix --baseline leaves baselined findings alone (#109)", async () => {
    const root = join(tmp, "fix-baseline");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "old.gd"), "extends Node\n\nvar l: Label = $L\n");
    const base = join(root, "baseline.json");
    expect(await runCli(["lint", root, "--write-baseline", base], () => {}, () => {})).toBe(0);
    writeFileSync(join(root, "new.gd"), "extends Node\n\nvar m: Label = $M\n");
    let out = "";
    let err = "";
    const code = await runCli(["lint", root, "--fix", "--baseline", base], (s) => (out += s), (s) => (err += s));
    expect(code).toBe(0);
    expect(err).toContain("applied 1 fix(es) in 1 file(s)");
    expect(readFileSync(join(root, "old.gd"), "utf-8")).toBe("extends Node\n\nvar l: Label = $L\n");
    expect(readFileSync(join(root, "new.gd"), "utf-8")).toBe("extends Node\n\n@onready var m: Label = $M\n");
    expect(JSON.parse(out).findings).toEqual([]);
  });

  it("positions are correct with CRLF line endings", async () => {
    const src = "extends Node\r\n\r\nvar label: Label = $Label\r\n";
    const { fixed } = await roundTrip(src);
    expect(fixed).toBe("extends Node\r\n\r\n@onready var label: Label = $Label\r\n");
  });

  it("emits SARIF fixes", async () => {
    const findings = await lintSource("x.gd", "extends Node\nvar l: Label = $L\n", config);
    const sarif = toSarif(findings, { projectRoot: tmp, version: "0.0.0", cwd: tmp }) as {
      runs: { results: { ruleId: string; fixes?: unknown[] }[] }[];
    };
    const r = sarif.runs[0]!.results.find((x) => x.ruleId === "missing-onready")!;
    expect(r.fixes).toEqual([
      {
        description: { text: "Add @onready" },
        artifactChanges: [
          {
            artifactLocation: { uri: "x.gd", uriBaseId: "%SRCROOT%" },
            replacements: [
              {
                deletedRegion: { startLine: 2, startColumn: 1, endLine: 2, endColumn: 1 },
                insertedContent: { text: "@onready " },
              },
            ],
          },
        ],
      },
    ]);
  });

  it("gdcorrect lint --fix rewrites files and reports what remains", async () => {
    const root = join(tmp, "fix-cli");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "a.gd"), "extends Node\n\nvar l: Label = $L\nvar untyped = 1\n");
    let out = "";
    let err = "";
    const code = await runCli(["lint", root, "--fix"], (s) => (out += s), (s) => (err += s));
    expect(code).toBe(0);
    expect(err).toContain("applied 1 fix(es) in 1 file(s)");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe("extends Node\n\n@onready var l: Label = $L\nvar untyped = 1\n");
    expect(JSON.parse(out).findings.map((f: { ruleId: string }) => f.ruleId)).toEqual(["untyped-declaration"]);
    expect(await runCli(["report", root, "--fix"], () => {}, () => {})).toBe(2);
  });

  it("gdcorrect lint --fix only re-lints modified files and matches a full re-run", async () => {
    const root = join(tmp, "fix-relint-subset");
    mkdirSync(root, { recursive: true });
    // a.gd has a fixable missing-onready and an untyped-declaration
    writeFileSync(join(root, "a.gd"), "extends Node\n\nvar l: Label = $L\nvar untyped = 1\n");
    // b.gd has an untyped-declaration and no fixable issues
    writeFileSync(join(root, "b.gd"), "extends Node\n\nvar untyped_b = 2\n");

    let out = "";
    let err = "";
    const spy = vi.spyOn(engine, "lintSource");
    let code: number;
    let relsLinted: string[];
    try {
      code = await runCli(["lint", root, "--fix"], (s) => (out += s), (s) => (err += s));
      relsLinted = spy.mock.calls.map((c) => c[0]);
    } finally {
      spy.mockRestore();
    }

    expect(code).toBe(0);
    expect(err).toContain("applied 1 fix(es) in 1 file(s)");
    // Initial lint: a.gd and b.gd. Post-fix re-lint: only the rewritten a.gd.
    expect(relsLinted).toEqual(["a.gd", "b.gd", "a.gd"]);

    // Verify output is identical to a fresh full run on the resulting state
    let freshOut = "";
    const freshCode = await runCli(["lint", root], (s) => (freshOut += s), () => {});
    expect(code).toBe(freshCode);

    const parsedOut = JSON.parse(out);
    const parsedFresh = JSON.parse(freshOut);
    expect(parsedOut).toEqual(parsedFresh);
  });
});

describe("unifiedDiff (#122)", () => {
  const edit = (src: string, find: string, replacement: string, insert = false) => {
    const start = src.indexOf(find);
    return { start, end: insert ? start : start + find.length, replacement };
  };

  it("shows an inserted prefix with three lines of context", () => {
    const src = "a\nb\nc\nd\nvar l = $L\ne\nf\ng\nh\n";
    expect(unifiedDiff("x.gd", src, [edit(src, "var l", "@onready ", true)])).toBe(
      "--- a/x.gd\n+++ b/x.gd\n@@ -2,7 +2,7 @@\n b\n c\n d\n-var l = $L\n+@onready var l = $L\n e\n f\n g\n",
    );
  });

  it("splits distant changes into hunks and merges near ones, tracking added lines", () => {
    const lines = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
    const src = lines.join("\n") + "\n";
    const d = unifiedDiff("x.gd", src, [
      edit(src, "l2\n", "l2\nnew\n"), // adds a line
      edit(src, "l4\n", "L4\n"), // near: same hunk
      edit(src, "l18\n", "L18\n"), // far: new hunk, shifted by one line
    ]);
    expect(d.split("\n").filter((l) => l.startsWith("@@"))).toEqual(["@@ -1,7 +1,8 @@", "@@ -15,6 +16,6 @@"]);
    expect(d).toContain("-l2\n+l2\n+new\n");
  });

  it("strips CR from CRLF lines and is empty without edits", () => {
    const src = "a\r\nvar l = $L\r\n";
    expect(unifiedDiff("x.gd", src, [edit(src, "var", "@onready ", true)])).toBe(
      "--- a/x.gd\n+++ b/x.gd\n@@ -1,2 +1,2 @@\n a\n-var l = $L\n+@onready var l = $L\n",
    );
    expect(unifiedDiff("x.gd", src, [])).toBe("");
  });
});

describe("gdcorrect lint --fix --dry-run (#122)", () => {
  it("prints a diff and writes nothing", async () => {
    const root = join(tmp, "fix-dry-run");
    mkdirSync(root, { recursive: true });
    const before = "extends Node\n\nvar l: Label = $L\n";
    writeFileSync(join(root, "a.gd"), before);
    let out = "";
    let err = "";
    const code = await runCli(["lint", root, "--fix", "--dry-run"], (s) => (out += s), (s) => (err += s));
    expect(code).toBe(0);
    expect(err).toContain("would apply 1 fix(es) in 1 file(s); nothing written.");
    expect(out).toBe("--- a/a.gd\n+++ b/a.gd\n@@ -1,3 +1,3 @@\n extends Node\n \n-var l: Label = $L\n+@onready var l: Label = $L");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(before);
    expect(await runCli(["lint", root, "--dry-run"], () => {}, () => {})).toBe(2);
  });
});
