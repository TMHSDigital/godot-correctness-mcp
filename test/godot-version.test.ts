import { describe, expect, it } from "vitest";
import { apiVersionNote, godotVersionFromProjectSource, pinnedVersionFor } from "../src/project/godot-version.js";

const project = (features: string): string =>
  `config_version=5\n\n[application]\n\nconfig/features=PackedStringArray(${features})\n`;

describe("project.godot version parsing (#113)", () => {
  it("orders versions numerically and takes the highest", () => {
    expect(godotVersionFromProjectSource(project('"4.3", "4.5", "Forward Plus"'))).toBe("4.5");
    expect(godotVersionFromProjectSource(project('"4.9", "4.10"'))).toBe("4.10");
    expect(pinnedVersionFor("4.10")).toBe("4.7");
  });

  it("maps another major version to no API data, with a note", () => {
    expect(pinnedVersionFor("5.0")).toBeNull();
    expect(apiVersionNote("5.0")).toContain("has no API data");
    expect(pinnedVersionFor("3.6")).toBeNull();
  });

  it("returns null instead of throwing for an unparseable or versionless project.godot", () => {
    expect(godotVersionFromProjectSource("[application\nconfig/features=PackedStringArray(\"4.5\"")).toBeNull();
    expect(godotVersionFromProjectSource("\u0000\u0001 not a godot file {{{")).toBeNull();
    expect(godotVersionFromProjectSource(project('"Forward Plus"'))).toBeNull();
    expect(pinnedVersionFor(null)).toBeNull();
    expect(apiVersionNote(null)).toBeNull();
  });
});
