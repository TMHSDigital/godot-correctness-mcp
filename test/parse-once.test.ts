import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// Count tree-sitter parses per source text.
const parses = new Map<string, number>();
vi.mock("../src/gdscript/parser.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/gdscript/parser.js")>();
  return {
    ...mod,
    parseGDScript: (source: string) => {
      parses.set(source, (parses.get(source) ?? 0) + 1);
      return mod.parseGDScript(source);
    },
  };
});

const { projectReport, validateSceneFiles } = await import("../src/scenes/report.js");

const tmp = mkdtempSync(join(tmpdir(), "gdc-parse-once-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function write(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
}

const A = 'extends Node\n\n@onready var l: Label = $L\n@onready var m: Node = get_node("Missing")\n';
const B = "extends Node\n\nvar x: int = 1\n";

describe("script parses (#127)", () => {
  const root = join(tmp, "p");
  write(root, {
    "project.godot": '[application]\nconfig/features=PackedStringArray("4.5")\n',
    "a.gd": A,
    "b.gd": B,
    "main.tscn":
      '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://a.gd" id="1"]\n[ext_resource type="Script" path="res://b.gd" id="2"]\n\n' +
      '[node name="Main" type="Node"]\nscript = ExtResource("1")\n\n[node name="L" type="Label" parent="."]\n\n' +
      '[node name="Other" type="Node" parent="."]\nscript = ExtResource("2")\n',
  });

  it("report parses each script exactly once", async () => {
    parses.clear();
    const r = await projectReport(root);
    expect(r.scenes.map((f) => `${f.file}:${f.line} ${f.ruleId}`)).toEqual(["a.gd:4 scene-node-path-missing"]);
    expect(parses.get(A)).toBe(1);
    expect(parses.get(B)).toBe(1);
  });

  it("validate-scenes skips scripts with no node path literal", async () => {
    parses.clear();
    const f = await validateSceneFiles(root);
    expect(f.map((x) => `${x.file}:${x.line}`)).toEqual(["a.gd:4"]);
    expect(parses.get(A)).toBe(1);
    expect(parses.has(B)).toBe(false);
  });
});
