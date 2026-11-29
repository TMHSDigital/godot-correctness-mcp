import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parseArgs, runCli, validateArgs } from "../src/cli.js";

const tmp = mkdtempSync(join(tmpdir(), "gdc-cli-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const LINT_PROJECT = resolve("test/fixtures/lint-project");
const CLEAN_PROJECT = resolve("test/fixtures/clean-project");
const VERSION = JSON.parse(readFileSync("package.json", "utf-8")).version as string;

function project(name: string, files: Record<string, string>): string {
  const root = join(tmp, name);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

async function cli(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runCli(argv, (s) => (out += s + "\n"), (s) => (err += s + "\n"));
  return { code, out, err };
}

/** A project whose only findings are warnings (untyped declarations). */
const warningsOnly = (): string => project(`warn-${Math.random().toString(36).slice(2)}`, { "a.gd": "var a = 1\nvar b = 2\n" });

describe("argument errors", () => {
  it.each([
    [["lint", LINT_PROJECT, "--formt", "pretty"], "Unknown option: --formt"],
    [["lint", LINT_PROJECT, "--write-baselin", "out.json"], "Unknown option: --write-baselin"],
    [["lint", LINT_PROJECT, "--write-baseline"], "--write-baseline needs a value"],
    [["lint", LINT_PROJECT, "--baseline"], "--baseline needs a value"],
    [["lint", LINT_PROJECT, "--baseline="], "--baseline needs a value"],
    [["lint", LINT_PROJECT, "--format", "--baseline", "b.json"], "--format needs a value"],
    [["lint", LINT_PROJECT, "extra"], "Unexpected argument: extra"],
    [["lnt", LINT_PROJECT], "unknown command: lnt"],
  ])("%j exits 2 with a clear message", async (argv, message) => {
    const r = await cli(...argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain(message);
    expect(r.out).toBe("");
  });

  it("does not write a baseline when the path is missing", async () => {
    const root = warningsOnly();
    expect((await cli("lint", root, "--write-baseline")).code).toBe(2);
  });

  it("rejects an unknown --fail-on level", async () => {
    const r = await cli("lint", LINT_PROJECT, "--fail-on", "warn");
    expect(r.code).toBe(2);
    expect(r.err).toContain("Unknown --fail-on level: warn");
  });
});

describe("--help and --version", () => {
  it.each([["--help"], ["-h"], ["help"], ["lint", "--help"]])("%j prints help to stdout and exits 0", async (...argv) => {
    const r = await cli(...argv);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: gdcorrect <command> <projectPath>");
    expect(r.out).toContain("validate-registries");
    expect(r.out).toContain("--fail-on");
    expect(r.out).toContain("Exit codes:");
  });

  it.each([["--version"], ["-v"]])("%s prints the package version", async (flag) => {
    const r = await cli(flag);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(VERSION);
  });

  it("bare invocation prints usage to stderr and exits 2", async () => {
    const r = await cli();
    expect(r.code).toBe(2);
    expect(r.err).toContain("gdcorrect --help");
  });
});

describe("--fail-on", () => {
  it("defaults to error: warnings-only projects exit 0, error projects exit 1", async () => {
    expect((await cli("lint", warningsOnly())).code).toBe(0);
    expect((await cli("lint", LINT_PROJECT)).code).toBe(1);
  });

  it.each([
    ["warning", 1],
    ["info", 1],
    ["error", 0],
    ["none", 0],
  ] as const)("--fail-on %s on a warnings-only project exits %i", async (level, code) => {
    expect((await cli("lint", warningsOnly(), "--fail-on", level)).code).toBe(code);
    expect((await cli("lint", warningsOnly(), `--fail-on=${level}`)).code).toBe(code);
  });

  it("--fail-on none never fails on findings", async () => {
    expect((await cli("lint", LINT_PROJECT, "--fail-on", "none")).code).toBe(0);
  });
});

describe("pretty output", () => {
  it("groups by file, sorts by position, and ends with a summary", async () => {
    const root = project("pretty", {
      "b.gd": "var z = 1\n",
      "a.gd": "extends Node\nvar y = 2\nvar x = 1\n",
    });
    const r = await cli("lint", root, "--format", "pretty");
    expect(r.code).toBe(0);
    const lines = r.out.trimEnd().split("\n");
    expect(lines[0]).toBe("a.gd");
    expect(lines[1]).toMatch(/^ {2}2:1 {2}WARNING untyped-declaration$/);
    expect(lines[3]).toMatch(/^ {2}3:1 {2}WARNING untyped-declaration$/);
    expect(lines).toContain("b.gd");
    expect(lines.at(-1)).toBe("3 finding(s): 0 error(s), 3 warning(s), 0 info.");
  });

  it("-f pretty and --format=pretty match --format pretty", async () => {
    const a = await cli("lint", LINT_PROJECT, "--format", "pretty");
    expect((await cli("lint", LINT_PROJECT, "-f", "pretty")).out).toBe(a.out);
    expect((await cli("lint", LINT_PROJECT, "--format=pretty")).out).toBe(a.out);
  });

  it("prints an empty summary for a clean project", async () => {
    const r = await cli("lint", CLEAN_PROJECT, "--format", "pretty");
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("0 finding(s): 0 error(s), 0 warning(s), 0 info.");
  });
});

describe("baselines with other commands and formats", () => {
  const errorScript = "extends CharacterBody2D\n\nfunc _physics_process(delta: float) -> void:\n\tvelocity = Vector2.RIGHT * 10.0 * delta\n\tmove_and_slide()\n";

  it("conflicting --baseline and --write-baseline exit 2 even with a valid baseline", async () => {
    const root = warningsOnly();
    const b = join(root, "b.json");
    expect((await cli("lint", root, "--write-baseline", b)).code).toBe(0);
    const r = await cli("lint", root, "--baseline", b, "--write-baseline", join(root, "c.json"));
    expect(r.code).toBe(2);
    expect(r.err).toContain("not both");
  });

  it("report --baseline: the exit code reflects only new errors", async () => {
    const root = project("report-baseline", { "project.godot": "[application]\n", "p.gd": errorScript });
    const b = join(root, "b.json");
    expect((await cli("report", root)).code).toBe(1);
    expect((await cli("report", root, "--write-baseline", b)).code).toBe(0);
    const r = await cli("report", root, "--baseline", b);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ lint: [], totalFindings: 0, errorCount: 0, baselined: 1, staleBaselineEntries: 0 });
  });

  it("validate-scenes --baseline only reports new findings", async () => {
    const tscn = (id: string) => `[gd_scene format=3]\n\n[node name="R" type="Node"]\nv = ExtResource("${id}")\n`;
    const root = project("scenes-baseline", { "a.tscn": tscn("gone") });
    const b = join(root, "b.json");
    await cli("validate-scenes", root, "--write-baseline", b);
    writeFileSync(join(root, "b.tscn"), tscn("also_gone"));
    const r = await cli("validate-scenes", root, "--baseline", b);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).findings.map((f: { file: string }) => f.file)).toEqual(["b.tscn"]);
  });

  it("--baseline with --files does not count unlinted files' entries as stale (#106)", async () => {
    const root = project("files-baseline", { "a.gd": "var a = 1\n", "b.gd": "var b = 1\n", "c.gd": "var c = 1\n" });
    const b = join(root, "b.json");
    await cli("lint", root, "--write-baseline", b);
    const r = await cli("lint", root, "--files", join(root, "a.gd"), "--baseline", b);
    expect(JSON.parse(r.out)).toMatchObject({ findings: [], warningCount: 0, baselined: 1, staleBaselineEntries: 0 });
    expect(r.err).not.toContain("stale");
    // A fixed finding in a linted file is still stale.
    writeFileSync(join(root, "a.gd"), "var a: int = 1\n");
    const fixed = await cli("lint", root, "--files", join(root, "a.gd"), "--baseline", b);
    expect(JSON.parse(fixed.out)).toMatchObject({ findings: [], baselined: 0, staleBaselineEntries: 1 });
  });

  it("--baseline with --format sarif emits only new results", async () => {
    const root = project("sarif-baseline", { "a.gd": "var a = 1\n" });
    const b = join(root, "b.json");
    await cli("lint", root, "--write-baseline", b);
    writeFileSync(join(root, "c.gd"), "var c = 1\n");
    const r = await cli("lint", root, "--baseline", b, "--format", "sarif");
    const results = JSON.parse(r.out).runs[0].results;
    expect(results).toHaveLength(1);
    expect(results[0].locations[0].physicalLocation.artifactLocation.uri).toMatch(/c\.gd$/);
  });

  it("counts identical findings: a third copy of a twice-baselined line is one new finding", async () => {
    const root = project("dup-baseline", { "a.gd": "var a = 1\nvar a = 1\n" });
    const b = join(root, "b.json");
    await cli("lint", root, "--write-baseline", b);
    writeFileSync(join(root, "a.gd"), "var a = 1\nvar a = 1\nvar a = 1\n");
    const r = await cli("lint", root, "--baseline", b);
    expect(JSON.parse(r.out)).toMatchObject({ warningCount: 1, baselined: 2 });
  });

  it("a baseline written from CRLF source still matches after converting to LF", async () => {
    const root = project("crlf-baseline", { "a.gd": "extends Node\r\nvar a = 1\r\n" });
    const b = join(root, "b.json");
    await cli("lint", root, "--write-baseline", b);
    writeFileSync(join(root, "a.gd"), "extends Node\nvar a = 1\n");
    expect(JSON.parse((await cli("lint", root, "--baseline", b)).out)).toMatchObject({ findings: [], baselined: 1 });
  });

  it("uses singular and plural wording for stale entries", async () => {
    const root = project("stale-grammar", { "a.gd": "var a = 1\nvar b = 2\n" });
    const b = join(root, "b.json");
    await cli("lint", root, "--write-baseline", b);
    writeFileSync(join(root, "a.gd"), "var a = 1\n");
    expect((await cli("lint", root, "--baseline", b)).err).toContain("1 baseline entry is stale");
    writeFileSync(join(root, "a.gd"), "extends Node\n");
    expect((await cli("lint", root, "--baseline", b)).err).toContain("2 baseline entries are stale");
  });
});

describe("--files and --changed-since", () => {
  const files = (out: string): string[] => [...new Set(JSON.parse(out).findings.map((f: { file: string }) => f.file))] as string[];

  it("--files lints only the named files (relative or absolute, comma-separated or repeated)", async () => {
    const root = project("files-flag", { "a.gd": "var a = 1\n", "b.gd": "var b = 1\n", "c/d.gd": "var d = 1\n" });
    expect(files((await cli("lint", root, "--files", join(root, "a.gd"))).out)).toEqual(["a.gd"]);
    expect(files((await cli("lint", root, "--files", `${join(root, "a.gd")},${join(root, "c/d.gd")}`)).out)).toEqual(["a.gd", "c/d.gd"]);
    expect(
      files((await cli("lint", root, "--files", join(root, "b.gd"), "--files", join(root, "c/d.gd"))).out),
    ).toEqual(["b.gd", "c/d.gd"]);
  });

  it("still applies include/exclude to --files, warning when nothing is left", async () => {
    const root = project("files-exclude", {
      "godot-correctness.config.json": JSON.stringify({ exclude: ["vendor/**"] }),
      "vendor/v.gd": "var v = 1\n",
      "a.gd": "var a = 1\n",
    });
    const excluded = await cli("lint", root, "--files", join(root, "vendor/v.gd"));
    expect(excluded.out).toBe("");
    expect(excluded.err).toContain(join(root, "vendor/v.gd"));
    expect(excluded.err).toContain("excluded");
    expect(excluded.code).toBe(2);
  });

  it("warns on --files paths that match nothing and exits 2 when none match", async () => {
    const root = project("files-dropped", {
      "godot-correctness.config.json": JSON.stringify({ exclude: ["vendor/**"] }),
      "a.gd": "var a = 1\n",
      "vendor/v.gd": "var v = 1\n",
      "note.txt": "x\n",
    });
    // A missing path is named with its reason; the good file is still linted.
    const mixed = await cli("lint", root, "--files", "missing.gd", "--files", join(root, "a.gd"));
    expect(mixed.err).toContain("missing.gd");
    expect(mixed.err).toContain("does not exist");
    expect(files(mixed.out)).toEqual(["a.gd"]);
    expect(mixed.code).toBe(0);

    // A path outside the project root is ignored with a warning.
    writeFileSync(join(dirname(root), "outside.gd"), "var o = 1\n");
    const outside = await cli("lint", root, "--files", join(root, "..", "outside.gd"));
    expect(outside.err).toContain("outside.gd");
    expect(outside.err).toContain("outside the project root");

    // An excluded script is named as excluded, and matching nothing is a usage error.
    const excluded = await cli("lint", root, "--files", join(root, "vendor/v.gd"));
    expect(excluded.err).toContain(join(root, "vendor/v.gd"));
    expect(excluded.err).toContain("excluded");
    expect(excluded.code).toBe(2);

    // A non-script file is named as not a .gd script.
    const notScript = await cli("lint", root, "--files", join(root, "note.txt"));
    expect(notScript.err).toContain("not a .gd script");
    expect(notScript.code).toBe(2);

    // No matching paths at all is a usage error.
    expect((await cli("lint", root, "--files", "missing.gd")).code).toBe(2);
  });

  it("resolves --files paths relative to the project root when the cwd differs", async () => {
    const root = project("files-root-relative", { "a.gd": "var a = 1\n" });
    const found = await cli("lint", root, "--files", "a.gd");
    expect(files(found.out)).toEqual(["a.gd"]);
    expect(found.code).toBe(0);
  });

  it.runIf(process.platform === "win32")("matches --files paths case-insensitively on case-insensitive filesystems", async () => {
    const root = project("files-case", { "a.gd": "var a = 1\n" });
    const found = await cli("lint", root, "--files", join(root, "A.GD"));
    expect(files(found.out)).toEqual(["a.gd"]);
  });

  it("is rejected with --write-baseline", async () => {
    const root = project("files-reject", { "a.gd": "var a = 1\n" });
    expect((await cli("lint", root, "--files", "a.gd", "--write-baseline", join(root, "b.json"))).code).toBe(2);
  });

  describe("narrowing the scene, project, registry and report commands (#121)", () => {
    const scene = (script: string, extra = "") =>
      `[gd_scene format=3]\n\n[ext_resource type="Script" path="res://${script}" id="1"]\n\n` +
      `[node name="R" type="Node"]\nscript = ExtResource("1")\n${extra}`;
    const files = {
      "project.godot": '[application]\nrun/main_scene="res://gone.tscn"\n\n[input]\n\njump={\n"events": []\n}\n',
      "godot-correctness.config.json": JSON.stringify({ registryDirs: ["reg"] }),
      "a.gd": 'extends Node\n\n@onready var x: Node = $NoA\n\nfunc f() -> void:\n\tInput.is_action_pressed("typo_a")\n',
      "b.gd": 'extends Node\n\n@onready var y: Node = $NoB\n\nfunc f() -> void:\n\tInput.is_action_pressed("typo_b")\n',
      "a.tscn": scene("a.gd", 'v = ExtResource("missing_a")\n'),
      "b.tscn": scene("b.gd", 'v = ExtResource("missing_b")\n'),
      "reg/one.tres": '[gd_resource type="Resource" format=3]\n\n[resource]\nicon_path = "res://none1.png"\n',
      "reg/two.tres": '[gd_resource type="Resource" format=3]\n\n[resource]\nicon_path = "res://none2.png"\n',
    };
    const where = (out: string, key = "findings") =>
      (JSON.parse(out)[key] as { file: string; ruleId: string }[]).map((f) => `${f.file} ${f.ruleId}`);

    it("validate-scenes checks a given scene, and the scenes attaching a given script", async () => {
      const root = project("narrow-scenes", files);
      expect(where((await cli("validate-scenes", root, "--files", "b.tscn")).out)).toEqual([
        "b.tscn scene-missing-ext-resource-id",
        "b.gd scene-node-path-missing",
      ]);
      expect(where((await cli("validate-scenes", root, "--files", "a.gd")).out)).toEqual([
        "a.tscn scene-missing-ext-resource-id",
        "a.gd scene-node-path-missing",
      ]);
    });

    it("validate-project checks project.godot only when it is given", async () => {
      const root = project("narrow-project", files);
      expect(where((await cli("validate-project", root, "--files", "a.gd")).out)).toEqual([
        "a.gd project-input-action-undefined",
      ]);
      expect(where((await cli("validate-project", root, "--files", "project.godot")).out)).toEqual([
        "project.godot project-main-scene-missing",
        "a.gd project-input-action-undefined",
        "b.gd project-input-action-undefined",
      ]);
    });

    it("validate-registries checks only the given registry files", async () => {
      const root = project("narrow-registries", files);
      const r = await cli("validate-registries", root, "--files", "reg/two.tres");
      expect(where(r.out)).toEqual(["reg/two.tres registry-dangling-path"]);
      expect(JSON.parse(r.out).entries.map((e: { file: string }) => e.file)).toEqual(["reg/two.tres"]);
    });

    it("report narrows every category, and rejects files no check covers", async () => {
      const root = project("narrow-report", files);
      const out = JSON.parse((await cli("report", root, "--files", "b.gd")).out);
      expect([...out.scenes, ...out.project, ...out.registries, ...out.lint].map((f: { file: string }) => f.file).sort()).toEqual([
        "b.gd", "b.gd", "b.tscn",
      ]);
      const r = await cli("validate-registries", root, "--files", "a.gd");
      expect(r.code).toBe(2);
      expect(r.err).toContain("ignoring --files 'a.gd': not a file this command checks.");
      expect(r.err).toContain("none of the --files paths match a file this command checks.");
    });
  });

  it("--changed-since lints committed, uncommitted and untracked changes since a ref", { timeout: 30_000 }, async (ctx) => {
    const { execFileSync } = await import("node:child_process");
    const root = project("changed", { "jogador_é.gd": "var o = 1\n", "kept.gd": "var k = 1\n" });
    // gpgsign off: a developer's global commit signing must not break the test.
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], {
        stdio: "ignore",
      });
    try {
      git("init", "-q");
    } catch {
      ctx.skip(); // git unavailable
    }
    git("add", ".");
    git("commit", "-qm", "base");
    writeFileSync(join(root, "committed.gd"), "var c = 1\n");
    git("add", "committed.gd");
    git("commit", "-qm", "next");
    writeFileSync(join(root, "jogador_é.gd"), "var o = 2\n"); // uncommitted change
    writeFileSync(join(root, "玩家.gd"), "var n = 1\n"); // untracked
    const r = await cli("lint", root, "--changed-since", "HEAD~1");
    expect(r.code).toBe(0);
    expect(files(r.out).sort()).toEqual(["committed.gd", "jogador_é.gd", "玩家.gd"]);
    // An unmatched --files path is warned about, but the changed files still run.
    const both = await cli("lint", root, "--files", "missing.gd", "--changed-since", "HEAD~1");
    expect(both.err).toContain("missing.gd");
    expect(both.code).toBe(0);
    expect(files(both.out).sort()).toEqual(["committed.gd", "jogador_é.gd", "玩家.gd"]);
    expect((await cli("lint", root, "--changed-since", "--bad")).code).toBe(2);
    expect((await cli("lint", root, "--changed-since", "no-such-ref")).code).toBe(2);
  });

  it("--changed-since edge cases (#113)", { timeout: 30_000 }, async (ctx) => {
    const { execFileSync } = await import("node:child_process");
    const root = project("changed-edges", { "gone.gd": "var g = 1\n", "old_name.gd": "var o = 1\n", "x.gd": "var x = 1\n" });
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], {
        stdio: "ignore",
      });
    try {
      git("init", "-q");
    } catch {
      ctx.skip();
    }
    git("add", ".");
    git("commit", "-qm", "base");
    git("rm", "-q", "gone.gd"); // deleted since the ref: not reported, no crash
    git("mv", "old_name.gd", "new_name.gd"); // renamed: reported under the new path
    writeFileSync(join(root, "x.gd"), "var x = 2\n");
    const r = await cli("lint", root, "--changed-since", "HEAD");
    expect(r.code).toBe(0);
    expect(files(r.out).sort()).toEqual(["new_name.gd", "x.gd"]);
    // --files and --changed-since combine without duplicates.
    expect(files((await cli("lint", root, "--files", "x.gd", "--changed-since", "HEAD")).out).sort()).toEqual([
      "new_name.gd", "x.gd",
    ]);
    const leading = await cli("lint", root, "--changed-since=-x");
    expect(leading.code).toBe(2);
    expect(leading.err).toContain("Invalid git ref: -x");
  });

  it("--changed-since outside a git work tree exits 2 with git's reason", async () => {
    const outside = mkdtempSync(join(tmpdir(), "gdc-nogit-"));
    // The temp dir may itself sit inside a repository (e.g. a home directory under git).
    const ceiling = process.env["GIT_CEILING_DIRECTORIES"];
    process.env["GIT_CEILING_DIRECTORIES"] = dirname(outside);
    try {
      writeFileSync(join(outside, "a.gd"), "var a = 1\n");
      const r = await cli("lint", outside, "--changed-since", "HEAD");
      expect(r.code).toBe(2);
      expect(r.err).toContain("git diff failed");
    } finally {
      if (ceiling === undefined) delete process.env["GIT_CEILING_DIRECTORIES"];
      else process.env["GIT_CEILING_DIRECTORIES"] = ceiling;
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("relative --files resolve against the current directory or the project root (#113)", async () => {
    const root = project("files-relative", { "a.gd": "var a = 1\n", "sub/b.gd": "var b = 1\n" });
    const cwd = vi.spyOn(process, "cwd");
    try {
      cwd.mockReturnValue(root);
      expect(files((await cli("lint", root, "--files", "sub/b.gd")).out)).toEqual(["sub/b.gd"]);
      cwd.mockReturnValue(join(root, "sub"));
      expect(files((await cli("lint", root, "--files", "b.gd")).out)).toEqual(["sub/b.gd"]);
      cwd.mockReturnValue(tmpdir());
      expect(files((await cli("lint", root, "--files", "a.gd")).out)).toEqual(["a.gd"]);
    } finally {
      cwd.mockRestore();
    }
  });
});

describe("rules command and output order (#109)", () => {
  it.each([
    [["rules", "--fail-on", "bogus"], "--fail-on"],
    [["rules", "--fix"], "--fix"],
    [["rules", "--files", "a.gd"], "--files"],
    [["rules", "--baseline", "b.json"], "--baseline"],
    [["rules", "--write-baseline", "b.json"], "--write-baseline"],
    [["rules", "--changed-since", "HEAD"], "--changed-since"],
  ])("%j is rejected with exit 2", async (argv, flag) => {
    const r = await cli(...argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain(`${flag} does not apply to the rules command`);
  });

  it("rules with no stray flags still works", async () => {
    expect((await cli("rules")).code).toBe(0);
  });

  it("orders findings and baseline entries by code unit, not locale", async () => {
    // Under most ICU locales "a.gd" sorts before "B.gd"; code-unit order puts "B" first.
    const root = project("order", { "a.gd": "var a = 1\n", "B.gd": "var b = 1\n" });
    const files = JSON.parse((await cli("lint", root)).out).findings.map((f: { file: string }) => f.file);
    expect(files).toEqual(["B.gd", "a.gd"]);
    const b = join(root, "b.json");
    await cli("lint", root, "--write-baseline", b);
    expect(JSON.parse(readFileSync(b, "utf-8")).entries.map((e: { file: string }) => e.file)).toEqual(["B.gd", "a.gd"]);
  });
});

describe("flag combinations (#119)", () => {
  const root = fileURLToPath(new URL("./fixtures/clean-project", import.meta.url));
  it.each([
    [["rules", "--fail-on", "warning"], "gdcorrect: --fail-on does not apply to the rules command."],
    [["rules", "--fix", "--dry-run"], "gdcorrect: --fix, --dry-run do not apply to the rules command."],
    [["nope", root], "gdcorrect: unknown command: nope"],
    [["lint", root, "--format", "xml"], "Unknown format: xml. Use one of: json, pretty, sarif, github."],
    [["lint", root, "--fail-on", "fatal"], "Unknown --fail-on level: fatal. Use one of: error, warning, info, none."],
    [["lint", root, "--baseline", "a.json", "--write-baseline", "b.json"], "gdcorrect: use either --baseline or --write-baseline, not both."],
    [["lint", root, "--dry-run"], "gdcorrect: --dry-run only applies with --fix."],
    [["report", root, "--fix"], "gdcorrect: --fix only applies to the lint command (and not with --write-baseline)."],
    [["lint", root, "--fix", "--write-baseline", "b.json"], "gdcorrect: --fix only applies to the lint command (and not with --write-baseline)."],
    [["lint", root, "--files", "a.gd", "--write-baseline", "b.json"], "gdcorrect: --write-baseline records the whole project; drop --files/--changed-since."],
  ])("%j is rejected", async (argv, message) => {
    expect(validateArgs(parseArgs(argv))?.split("\n")[0]).toBe(message);
    const r = await cli(...argv);
    expect(r.code).toBe(2);
    expect(r.err.split("\n")[0]).toBe(message);
  });

  it("accepts valid combinations", () => {
    for (const argv of [["lint", root], ["rules"], ["rules", root, "--format", "pretty"], ["lint", root, "--fix", "--dry-run", "--baseline", "b.json"]]) {
      expect(validateArgs(parseArgs(argv))).toBeNull();
    }
  });
});
