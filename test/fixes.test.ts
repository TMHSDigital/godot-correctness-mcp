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

describe("applyFixes edge cases (#111)", () => {
  const fx = (startLine: number, startCol: number, endLine: number, endCol: number, replacement: string) => ({
    file: "x.gd", line: startLine, col: startCol, ruleId: "missing-onready", severity: "warning" as const,
    message: "m", suggestion: "",
    fix: { description: "d", edits: [{ startLine, startCol, endLine, endCol, replacement }] },
  });

  it("skips a fix that overlaps one already applied", () => {
    const r = applyFixes("abcdef\n", [fx(1, 2, 1, 5, "X"), fx(1, 4, 1, 6, "Y")]);
    expect(r).toMatchObject({ source: "aXef\n", applied: 1 });
  });

  it("applies identical zero-width insertions once", () => {
    const r = applyFixes("var a\n", [fx(1, 1, 1, 1, "@onready "), fx(1, 1, 1, 1, "@onready ")]);
    expect(r).toMatchObject({ source: "@onready var a\n", applied: 1 });
  });

  it("puts an insertion before a replacement that starts at the same offset", () => {
    const r = applyFixes("abc\n", [fx(1, 2, 1, 2, "+"), fx(1, 2, 1, 3, "B")]);
    expect(r).toMatchObject({ source: "a+Bc\n", applied: 2 });
  });

  it("applies adjacent replacements", () => {
    const r = applyFixes("abc\n", [fx(1, 1, 1, 2, "A"), fx(1, 2, 1, 3, "B")]);
    expect(r).toMatchObject({ source: "ABc\n", applied: 2 });
  });

  it("counts columns in UTF-16 units after non-ASCII text, and keeps a BOM", async () => {
    const line = "var s = \"é😀\"; var t = 1";
    const col = line.indexOf("1") + 1;
    expect(applyFixes(`${line}\n`, [fx(1, col, 1, col + 1, "2")]).source).toBe(line.replace(/1$/, "2") + "\n");
    const { fixed } = await roundTrip("﻿extends Node\n\nvar l: Label = $L\n");
    expect(fixed).toBe("﻿extends Node\n\n@onready var l: Label = $L\n");
  });
});

describe("gdcorrect lint --fix flag combinations (#111)", () => {
  const fixable = "extends Node\n\nvar l: Label = $L\n";
  const fixed = "extends Node\n\n@onready var l: Label = $L\n";
  const run = async (...argv: string[]) => {
    let out = "";
    let err = "";
    const code = await runCli(argv, (s) => (out += s), (s) => (err += s));
    return { code, out, err };
  };
  const proj = (name: string, files: Record<string, string>): string => {
    const root = join(tmp, name);
    mkdirSync(root, { recursive: true });
    for (const [rel, body] of Object.entries(files)) writeFileSync(join(root, rel), body);
    return root;
  };

  it("a second --fix run applies nothing and leaves files unchanged", async () => {
    const root = proj("fix-twice", { "a.gd": fixable });
    expect((await run("lint", root, "--fix")).err).toContain("applied 1 fix(es) in 1 file(s)");
    const again = await run("lint", root, "--fix");
    expect(again.err).toContain("applied 0 fix(es) in 0 file(s)");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(fixed);
  });

  it("--fix --files rewrites only the named files", async () => {
    const root = proj("fix-files", { "a.gd": fixable, "b.gd": fixable });
    await run("lint", root, "--fix", "--files", "a.gd");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(fixed);
    expect(readFileSync(join(root, "b.gd"), "utf-8")).toBe(fixable);
  });

  it("--fix --changed-since rewrites only changed files", async (ctx) => {
    const { execFileSync } = await import("node:child_process");
    const root = proj("fix-changed", { "a.gd": fixable, "b.gd": fixable });
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", root, "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
    try {
      git("init", "-q");
      git("add", ".");
      git("commit", "-q", "-m", "init");
    } catch {
      ctx.skip();
    }
    writeFileSync(join(root, "b.gd"), fixable + "\n");
    await run("lint", root, "--fix", "--changed-since", "HEAD");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(fixable);
    expect(readFileSync(join(root, "b.gd"), "utf-8")).toBe(fixed + "\n");
  });

  it("--fix --fail-on warning exits 0 when every warning was fixed", async () => {
    const root = proj("fix-fail-on", { "a.gd": fixable });
    expect((await run("lint", root, "--fix", "--fail-on", "warning")).code).toBe(0);
  });

  it("does not rewrite a suppressed fixable finding", async () => {
    const src = "extends Node\n\nvar l: Label = $L  # gdcorrect-ignore[missing-onready]\n";
    const root = proj("fix-suppressed", { "a.gd": src });
    expect((await run("lint", root, "--fix")).err).toContain("applied 0 fix(es)");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(src);
  });

  it("reports a file it cannot write, still writes the others, and exits 2", async (ctx) => {
    const { chmodSync } = await import("node:fs");
    const root = proj("fix-readonly", { "a.gd": fixable, "b.gd": fixable });
    chmodSync(join(root, "a.gd"), 0o444);
    try {
      if (process.getuid?.() === 0) ctx.skip(); // root ignores file modes
      const r = await run("lint", root, "--fix");
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/could not write a\.gd: /);
      expect(r.err).toContain("applied 1 fix(es) in 1 file(s)");
      expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(fixable);
      expect(readFileSync(join(root, "b.gd"), "utf-8")).toBe(fixed);
    } finally {
      chmodSync(join(root, "a.gd"), 0o644);
    }
  });

  it("pretty and sarif output describe the rewritten files", async () => {
    const pretty = await run("lint", proj("fix-pretty", { "a.gd": fixable + "var u = 1\n" }), "--fix", "--format", "pretty");
    expect(pretty.out).toContain("untyped-declaration");
    expect(pretty.out).not.toContain("missing-onready");
    const sarif = await run("lint", proj("fix-sarif", { "a.gd": fixable + "var u = 1\n" }), "--fix", "--format", "sarif");
    const ids = JSON.parse(sarif.out).runs[0].results.map((r: { ruleId: string }) => r.ruleId);
    expect(ids).toEqual(["untyped-declaration"]);
  });
});
