import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PINNED_GODOT_VERSIONS } from "../src/capabilities.js";
import { DIFF_DEFAULT_FROM, DIFF_DEFAULT_TO, VERSION } from "../src/tools/api.js";
import { connectClient, listRegisteredTools } from "./helpers/tool-list.js";

const fixture = (rel: string): string => fileURLToPath(new URL(`./fixtures/${rel}`, import.meta.url));

let client: Client;
const tmp = mkdtempSync(join(tmpdir(), "gdc-tools-"));

beforeAll(async () => {
  client = await connectClient();
});
afterAll(async () => {
  await client.close();
  rmSync(tmp, { recursive: true, force: true });
});

interface CallResult {
  isError?: boolean;
  body: any;
}

async function call(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const r = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text: string }[];
  };
  const text = r.content[0]!.text;
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // SDK-level validation errors are plain text.
  }
  return { isError: r.isError, body };
}

describe("mcp-tools.json", () => {
  it("matches the registered tools exactly (run `npm run generate:tools` to refresh)", async () => {
    const committed = JSON.parse(readFileSync(new URL("../mcp-tools.json", import.meta.url), "utf-8"));
    expect(await listRegisteredTools()).toEqual(committed);
  });
});

describe("version wiring", () => {
  it("derives the version enum and api_diff defaults from PINNED_GODOT_VERSIONS", () => {
    expect(VERSION.options).toEqual([...PINNED_GODOT_VERSIONS]);
    expect([DIFF_DEFAULT_FROM, DIFF_DEFAULT_TO]).toEqual(PINNED_GODOT_VERSIONS.slice(-2));
  });
});

describe("lint_file", () => {
  it("lints inline source without reading the path", async () => {
    const r = await call("lint_file", { path: join(tmp, "nope.gd"), source: "var x = 1\n" });
    expect(r.isError).toBeFalsy();
    expect(r.body.findings.some((f: any) => f.ruleId === "untyped-declaration")).toBe(true);
  });

  it("returns isError for a missing file", async () => {
    const r = await call("lint_file", { path: join(tmp, "missing.gd") });
    expect(r.isError).toBe(true);
    expect(typeof r.body.error).toBe("string");
  });

  it("applies the project root config to files in subfolders, with project-relative paths", async () => {
    const r = await call("lint_file", { path: fixture("lint-project/scripts/player.gd") });
    expect(r.isError).toBeFalsy();
    expect(r.body.file).toBe("scripts/player.gd");
    const untyped = r.body.findings.find((f: any) => f.ruleId === "untyped-declaration");
    expect(untyped?.severity).toBe("info");
    expect(r.body.findings.some((f: any) => f.ruleId === "float-grid-equality")).toBe(false);
  });

  it("reports an invalid config with its file name", async () => {
    const dir = join(tmp, "badcfg");
    mkdirSync(dir);
    writeFileSync(join(dir, "godot-correctness.config.json"), "{ not json");
    writeFileSync(join(dir, "a.gd"), "var x: int = 1\n");
    const r = await call("lint_file", { path: join(dir, "a.gd") });
    expect(r.isError).toBe(true);
    expect(r.body.error).toContain("godot-correctness.config.json");
  });
});

describe("project tools", () => {
  const missing = join(tmp, "does-not-exist");

  for (const name of ["lint_project", "validate_scenes", "validate_project_config", "validate_registries", "project_report"]) {
    it(`${name} returns isError for a nonexistent root`, async () => {
      const r = await call(name, { path: missing });
      expect(r.isError).toBe(true);
      expect(r.body.error).toContain("does not exist");
    });
  }

  it("project_report over MCP returns per-source findings for the scene fixture", async () => {
    const r = await call("project_report", { path: fixture("scene-project") });
    expect(r.isError).toBeFalsy();
    expect(r.body.scenes).toHaveLength(4);
    expect(r.body.project).toHaveLength(2);
    expect(r.body.registries).toHaveLength(2);
    expect(r.body.lint).toHaveLength(0);
  });

  it("validate_scenes includes the root like the CLI JSON", async () => {
    const r = await call("validate_scenes", { path: fixture("scene-project") });
    expect(r.body.root).toBe(fixture("scene-project"));
    expect(r.body.count).toBe(r.body.findings.length);
  });
});

describe("api tools errors", () => {
  it("api_diff with from === to is an error result", async () => {
    const v = PINNED_GODOT_VERSIONS[0];
    const r = await call("api_diff", { symbol: "Node", from: v, to: v });
    expect(r.isError).toBe(true);
  });

  it("api_class_summary for an unknown class is an error result", async () => {
    const r = await call("api_class_summary", { class: "NoSuchClassXyz", version: PINNED_GODOT_VERSIONS[0] });
    expect(r.isError).toBe(true);
  });
});

describe("CLI, MCP tools and report agree", () => {
  it("validate-scenes, validate_scenes and the report's scenes are identical", async () => {
    const { runCli } = await import("../src/cli.js");
    const { projectReport, reportFindings } = await import("../src/scenes/report.js");
    const root = fixture("scene-project");
    let out = "";
    await runCli(["validate-scenes", root], (s) => (out += s), () => {});
    const cliFindings = JSON.parse(out).findings;
    const tool = (await call("validate_scenes", { path: root })).body.findings;
    const report = await projectReport(root);
    expect(cliFindings.length).toBeGreaterThan(0);
    expect(tool).toEqual(cliFindings);
    expect(report.scenes).toEqual(cliFindings);

    out = "";
    await runCli(["report", root], (s) => (out += s), () => {});
    expect(reportFindings(JSON.parse(out))).toEqual(reportFindings(report));
  });
});

describe("CLI --baseline and MCP baseline payloads are identical (#103)", () => {
  const root = join(tmp, "parity-baseline");
  const write = (rel: string, body: string): void => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  const tscn = (id: string) => `[gd_scene format=3]\n\n[node name="R" type="Node"]\nv = ExtResource("${id}")\n`;
  const baseline = join(root, "b.json");

  beforeAll(async () => {
    const { runCli } = await import("../src/cli.js");
    write("project.godot", '[application]\n\nrun/main_scene="res://missing.tscn"\n');
    write("a.tscn", tscn("gone"));
    write("a.gd", "var a = 1\n");
    write("godot-correctness.config.json", JSON.stringify({ registryDirs: ["data"] }));
    write("data/item.tres", '[gd_resource type="Resource" format=3]\n\n[resource]\nicon_path = "res://nope.png"\n');
    await runCli(["report", root, "--write-baseline", baseline], () => {}, () => {});
    // New findings after the baseline: one per category where possible.
    write("b.tscn", tscn("also_gone"));
    write("b.gd", "var b = 1\n");
    write("data/other.tres", '[gd_resource type="Resource" format=3]\n\n[resource]\nicon_path = "res://gone.png"\n');
  });

  it.each([
    ["lint", "lint_project"],
    ["validate-scenes", "validate_scenes"],
    ["validate-project", "validate_project_config"],
    ["validate-registries", "validate_registries"],
    ["report", "project_report"],
  ])("%s matches %s, with and without a baseline", async (cmd, tool) => {
    const { runCli } = await import("../src/cli.js");
    for (const extra of [[], ["--baseline", baseline]]) {
      let out = "";
      await runCli([cmd, root, ...extra], (s) => (out += s), () => {});
      const args = extra.length ? { path: root, baseline } : { path: root };
      expect((await call(tool, args)).body).toEqual(JSON.parse(out));
    }
  });

  it("the baseline payload keeps the command's shape and adds the baseline counts", async () => {
    const r = (await call("project_report", { path: root, baseline })).body;
    expect(r.baselined).toBeGreaterThan(0);
    expect(r.totalFindings).toBe(r.scenes.length + r.project.length + r.registries.length + r.lint.length);
    expect(r.registryEntries.length).toBeGreaterThan(0);
    const reg = (await call("validate_registries", { path: root, baseline })).body;
    expect(reg.count).toBe(reg.findings.length);
    expect(reg.entries.length).toBeGreaterThan(0);
  });
});

describe("list_rules and baseline arguments", () => {
  it("list_rules returns lint and scene rules, with a project's effective config", async () => {
    const defaults = (await call("list_rules", {})).body;
    const ids = defaults.rules.map((r: { id: string }) => r.id);
    expect(ids).toContain("delta-misuse");
    expect(ids).toContain("scene-node-path-missing");
    expect(ids).toContain("unused-suppression");

    const root = join(tmp, "rules-project");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "project.godot"), '[application]\nconfig/features=PackedStringArray("4.5")\n');
    writeFileSync(
      join(root, "godot-correctness.config.json"),
      JSON.stringify({ rules: { "untyped-declaration": { enabled: false }, "delta-misuse": { severity: "warning" } } }),
    );
    const r = (await call("list_rules", { path: root })).body;
    expect(r.godotVersion).toBe("4.5");
    const byId = new Map(r.rules.map((x: { id: string }) => [x.id, x]));
    expect(byId.get("untyped-declaration")).toMatchObject({ enabled: false });
    expect(byId.get("delta-misuse")).toMatchObject({ enabled: true, severity: "warning", defaultSeverity: "error" });
  });

  it("lint_project and project_report honour a baseline", async () => {
    const root = join(tmp, "baseline-project");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "project.godot"), "[application]\n");
    writeFileSync(join(root, "a.gd"), "var a = 1\n");
    const { runCli } = await import("../src/cli.js");
    expect(await runCli(["report", root, "--write-baseline", join(root, "b.json")], () => {}, () => {})).toBe(0);
    writeFileSync(join(root, "c.gd"), "var c = 1\n");

    const lint = (await call("lint_project", { path: root, baseline: "b.json" })).body;
    expect(lint.findings.map((f: { file: string }) => f.file)).toEqual(["c.gd"]);
    expect(lint).toMatchObject({ baselined: 1, staleBaselineEntries: 0, warningCount: 1 });

    const report = (await call("project_report", { path: root, baseline: "b.json" })).body;
    expect(report.lint.map((f: { file: string }) => f.file)).toEqual(["c.gd"]);
    expect(report).toMatchObject({ totalFindings: 1, baselined: 1 });

    const missing = await call("validate_scenes", { path: root, baseline: "nope.json" });
    expect(missing.isError).toBe(true);
  });
});

describe("bounded tool responses (#129)", () => {
  const root = join(tmp, "many-findings");
  beforeAll(() => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "project.godot"), '[application]\nrun/main_scene="res://missing.tscn"\n');
    // 12 untyped declarations per file, 3 files: 36 lint findings.
    for (const n of ["a", "b", "c"]) {
      writeFileSync(join(root, `${n}.gd`), Array.from({ length: 12 }, (_, i) => `var ${n}${i} = ${i}\n`).join(""));
    }
  });

  it("returns everything unchanged when it fits", async () => {
    const r = (await call("lint_project", { path: root })).body;
    expect(r.findings).toHaveLength(36);
    expect(r.page).toBeUndefined();
  });

  it("pages lint_project with maxFindings/offset and keeps counts complete", async () => {
    const first = (await call("lint_project", { path: root, maxFindings: 10 })).body;
    expect(first.findings).toHaveLength(10);
    expect(first.warningCount).toBe(36);
    expect(first.page).toEqual({ offset: 0, limit: 10, returned: 10, total: 36, truncated: true, nextOffset: 10 });
    const last = (await call("lint_project", { path: root, maxFindings: 10, offset: 30 })).body;
    expect(last.findings).toHaveLength(6);
    expect(last.page).toEqual({ offset: 30, limit: 10, returned: 6, total: 36, truncated: false });
    const all = (await call("lint_project", { path: root, maxFindings: 1000 })).body.findings;
    expect(last.findings).toEqual(all.slice(30));
  });

  it("pages project_report across categories in output order", async () => {
    const full = (await call("project_report", { path: root, maxFindings: 1000 })).body;
    expect(full.project).toHaveLength(1);
    const r = (await call("project_report", { path: root, maxFindings: 3, offset: 0 })).body;
    // scenes (none), then project (1), then lint.
    expect(r.project).toHaveLength(1);
    expect(r.lint).toEqual(full.lint.slice(0, 2));
    expect(r.totalFindings).toBe(37);
    expect(r.page).toMatchObject({ returned: 3, total: 37, nextOffset: 3 });
  });

  it("summary mode returns counts instead of findings", async () => {
    const r = (await call("lint_project", { path: root, summary: true })).body;
    expect(r.findings).toEqual([]);
    expect(r.summary).toEqual({
      totalFindings: 36,
      bySeverity: { warning: 36 },
      byRule: { "untyped-declaration": 36 },
      filesWithFindings: 3,
      byFile: { "a.gd": 12, "b.gd": 12, "c.gd": 12 },
    });
  });
});

describe("narrowing the project tools with files (#121)", () => {
  const root = join(tmp, "narrow-tools");
  beforeAll(() => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "project.godot"), '[application]\nrun/main_scene="res://gone.tscn"\n');
    writeFileSync(join(root, "a.gd"), "var a = 1\n");
    writeFileSync(join(root, "b.gd"), "extends Node\n\n@onready var n: Node = $Nope\n");
    writeFileSync(
      join(root, "b.tscn"),
      '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://b.gd" id="1"]\n\n[node name="R" type="Node"]\nscript = ExtResource("1")\n',
    );
  });

  it("lint_project lints only the given files and lists ignored ones", async () => {
    const r = (await call("lint_project", { path: root, files: ["a.gd", "b.tscn", "nope.gd"] })).body;
    expect(r.findings.map((f: { file: string }) => f.file)).toEqual(["a.gd"]);
    expect(r.ignoredFiles).toEqual([
      { path: "nope.gd", reason: "does not exist" },
      { path: "b.tscn", reason: "not a .gd script" },
    ]);
  });

  it("validate_scenes covers the scenes attaching a given script; project_report skips project.godot", async () => {
    const scenes = (await call("validate_scenes", { path: root, files: ["b.gd"] })).body;
    expect(scenes.findings.map((f: { ruleId: string }) => f.ruleId)).toEqual(["scene-node-path-missing"]);
    const report = (await call("project_report", { path: root, files: ["a.gd"] })).body;
    expect(report.project).toEqual([]);
    expect(report.scenes).toEqual([]);
    expect(report.lint.map((f: { file: string }) => f.file)).toEqual(["a.gd"]);
  });

  it("errors when no given file is checked by the tool", async () => {
    const r = await call("validate_registries", { path: root, files: ["a.gd"] });
    expect(r.isError).toBe(true);
    expect(r.body.error).toContain("none of the 'files' paths match a file this command checks");
  });
});

describe("apply_fixes (#122)", () => {
  const root = join(tmp, "apply-fixes");
  const before = "extends Node\n\nvar l: Label = $L\n";
  beforeAll(() => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "project.godot"), "[application]\n");
    writeFileSync(join(root, "a.gd"), before);
  });

  it("is a dry run by default: returns diffs and writes nothing", async () => {
    const r = (await call("apply_fixes", { path: root })).body;
    expect(r).toMatchObject({ dryRun: true, applied: 1, fileCount: 1 });
    expect(r.files[0].diff).toContain("+@onready var l: Label = $L");
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe(before);
  });

  it("filters by rule and writes with dryRun: false", async () => {
    const none = (await call("apply_fixes", { path: root, rules: ["untyped-declaration"] })).body;
    expect(none).toMatchObject({ applied: 0, files: [] });
    const r = (await call("apply_fixes", { path: root, dryRun: false })).body;
    expect(r).toMatchObject({ dryRun: false, applied: 1 });
    expect(readFileSync(join(root, "a.gd"), "utf-8")).toBe("extends Node\n\n@onready var l: Label = $L\n");
    expect((await call("apply_fixes", { path: root })).body.applied).toBe(0);
  });
});

describe("MCP baseline filtering per category (#112)", () => {
  const fresh = (name: string): string => {
    const root = join(tmp, name);
    cpSync(fixture("scene-project"), root, { recursive: true });
    return root;
  };
  const writeBaseline = async (root: string, cmd: string, file = "b.json"): Promise<string> => {
    const { runCli } = await import("../src/cli.js");
    const path = join(root, file);
    expect(await runCli([cmd, root, "--write-baseline", path], () => {}, () => {})).toBe(0);
    return path;
  };

  it("validate_scenes returns only scenes added after the baseline", async () => {
    const root = fresh("bl-scenes");
    await writeBaseline(root, "validate-scenes");
    writeFileSync(join(root, "New.tscn"), '[gd_scene format=3]\n\n[node name="R" type="Node"]\nv = ExtResource("nope")\n');
    const r = (await call("validate_scenes", { path: root, baseline: "b.json" })).body;
    expect(r.findings.map((f: { file: string }) => f.file)).toEqual(["New.tscn"]);
    expect(r.count).toBe(1);
    expect(r.baselined).toBeGreaterThan(0);
  });

  it("validate_project_config absorbs an old bad autoload and reports a new one", async () => {
    const root = fresh("bl-project");
    // The fixture's Missing autoload is the old finding; New is added after the baseline.
    await writeBaseline(root, "validate-project");
    const godot = readFileSync(join(root, "project.godot"), "utf-8");
    writeFileSync(
      join(root, "project.godot"),
      // The fixture may be checked out with CRLF line endings.
      godot.replace(/(Missing="\*res:\/\/autoload\/nope\.gd"(\r?\n))/, '$1New="*res://gone_new.gd"$2'),
    );
    const r = (await call("validate_project_config", { path: root, baseline: "b.json" })).body;
    expect(r.findings.map((f: { message: string }) => f.message)).toEqual([
      'Autoload "New" points at a missing file: res://gone_new.gd',
    ]);
  });

  it("validate_registries keeps entries and returns only new dangling paths", async () => {
    const root = fresh("bl-registries");
    await writeBaseline(root, "validate-registries");
    writeFileSync(join(root, "registries", "fresh.tres"), '[gd_resource type="Resource" format=3]\n\n[resource]\nicon_path = "res://none.png"\n');
    const r = (await call("validate_registries", { path: root, baseline: "b.json" })).body;
    expect(r.findings.map((f: { file: string }) => f.file)).toEqual(["registries/fresh.tres"]);
    expect(r.entries.map((e: { file: string }) => e.file)).toContain("registries/fresh.tres");
    expect(r.entries.length).toBe(4);
  });

  it("project_report filters each category and keeps the counts consistent", async () => {
    const root = fresh("bl-report");
    const abs = await writeBaseline(root, "report");
    const before = (await call("project_report", { path: root })).body;
    writeFileSync(join(root, "extra.gd"), "var extra = 1\n");
    for (const baseline of [abs, "b.json"]) {
      const r = (await call("project_report", { path: root, baseline })).body;
      expect(r.scenes).toEqual([]);
      expect(r.project).toEqual([]);
      expect(r.registries).toEqual([]);
      expect(r.lint.map((f: { file: string }) => f.file)).toEqual(["extra.gd"]);
      expect(r.errorCount + r.warningCount + r.infoCount).toBe(r.totalFindings);
      expect(r.baselined).toBe(before.totalFindings);
    }
  });

  it("invalid baseline JSON is an error", async () => {
    const root = fresh("bl-invalid");
    writeFileSync(join(root, "bad.json"), "{ not json");
    expect((await call("validate_scenes", { path: root, baseline: "bad.json" })).isError).toBe(true);
  });

  it("sees edits between two calls (no stale per-run cache)", async () => {
    const root = fresh("bl-fresh");
    const first = (await call("lint_project", { path: root })).body.findings.length;
    writeFileSync(join(root, "added.gd"), "var a = 1\nvar b = 2\n");
    const second = (await call("lint_project", { path: root })).body.findings.length;
    expect(second).toBe(first + 2);
    writeFileSync(join(root, "added.gd"), "var a: int = 1\n");
    expect((await call("lint_project", { path: root })).body.findings.length).toBe(first);
  });
});
