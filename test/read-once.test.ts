import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// Count every readFileSync of a project file. vi.mock replaces node:fs for the
// modules under test, so reads that bypass the per-run cache show up here.
const reads = new Map<string, number>();
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const readFileSync = ((p: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => {
    const key = String(p);
    reads.set(key, (reads.get(key) ?? 0) + 1);
    return (fs.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readFileSync;
  return { ...fs, default: { ...fs, readFileSync }, readFileSync };
});

const { projectReport } = await import("../src/scenes/report.js");

const tmp = mkdtempSync(join(tmpdir(), "gdc-read-once-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function write(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
}

describe("projectReport file reads (#126)", () => {
  it("reads each project file at most once per run", async () => {
    const root = join(tmp, "p");
    write(root, {
      "project.godot":
        '[application]\nrun/main_scene="uid://main"\nconfig/features=PackedStringArray("4.5")\n\n[autoload]\nG="*uid://g"\n',
      "godot-correctness.config.json": JSON.stringify({ registryDirs: ["reg"] }),
      "a.gd": 'class_name A\nextends Node\n\n@onready var l: Label = $L\n\nfunc _on_p() -> void:\n\tpass\n',
      "a.gd.uid": "uid://a\n",
      "g.gd": "extends Node\n",
      "g.gd.uid": "uid://g\n",
      "main.tscn":
        '[gd_scene format=3 uid="uid://main"]\n\n[ext_resource type="Script" uid="uid://a" path="res://a.gd" id="1"]\n\n' +
        '[node name="Main" type="Node"]\nscript = ExtResource("1")\n\n[node name="L" type="Label" parent="."]\n\n' +
        '[node name="B" type="Button" parent="."]\n\n' +
        '[connection signal="pressed" from="B" to="." method="_on_p"]\n[connection signal="pressed" from="B" to="." method="_on_p"]\n',
      "reg/r1.tres": '[gd_resource type="Resource" format=3 uid="uid://r1"]\n\n[ext_resource type="Script" uid="uid://a" path="res://a.gd" id="1"]\n\n[resource]\nscript = ExtResource("1")\n',
      "reg/r2.tres": '[gd_resource type="Resource" format=3 uid="uid://r2"]\n\n[ext_resource type="Script" uid="uid://a" path="res://a.gd" id="1"]\n\n[resource]\nscript = ExtResource("1")\n',
    });
    reads.clear();
    const r = await projectReport(root);
    expect(r.registryEntries.map((e) => e.scriptClass)).toEqual(["A", "A"]);
    const projectReads = [...reads].filter(([p]) => p.startsWith(root));
    // Every file above was looked at (uid index, scenes, scripts, registries).
    expect(projectReads.length).toBe(9);
    expect(projectReads.filter(([, n]) => n > 1)).toEqual([]);
  });
});
