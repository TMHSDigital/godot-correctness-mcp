import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { isMainModule } from "../src/entry.js";

const dir = mkdtempSync(join(tmpdir(), "gdc-entry-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function trySymlink(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, "file");
    return true;
  } catch {
    return false; // e.g. Windows without symlink privilege
  }
}

describe("isMainModule", () => {
  const real = join(dir, "real.js");
  writeFileSync(real, "");
  const url = pathToFileURL(real).href;

  it("matches the module's own path", () => {
    expect(isMainModule(url, real)).toBe(true);
  });

  it("is false with no argv[1] or a different file", () => {
    expect(isMainModule(url, undefined)).toBe(false);
    expect(isMainModule(url, join(dir, "other.js"))).toBe(false);
  });

  it("matches when invoked through a symlink (npm bin shims)", (ctx) => {
    const link = join(dir, "link.js");
    if (!trySymlink(real, link)) ctx.skip();
    expect(isMainModule(url, link)).toBe(true);
  });
});

/**
 * These tests run the built CLI. Locally a missing build skips them; in CI
 * (where npm test runs after npm run build) a missing build is a failure, so
 * the only real-process exit-code tests can never be skipped silently.
 */
function requireBuilt(ctx: { skip: () => void }, cli: string): void {
  if (existsSync(cli)) return;
  if (process.env["CI"]) throw new Error(`${cli} is missing: run npm run build before npm test.`);
  ctx.skip();
}

// Spawning node is slow on loaded Windows runners; the default 5 s is too tight.
describe("built CLI exit codes", { timeout: 30_000 }, () => {
  const cli = resolve("dist/cli.js");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf-8" });

  // Spawned directly (no symlink) so this also runs on Windows CI, where
  // calling process.exit() after tree-sitter parsing used to exit 127.
  it("exits 0 on a clean project after parsing scripts", (ctx) => {
    requireBuilt(ctx, cli);
    const r = run("lint", resolve("test/fixtures/clean-project"));
    expect(r.stderr).not.toContain("Assertion failed");
    expect(r.status).toBe(0);
  });

  it("exits 1 when there are error findings", (ctx) => {
    requireBuilt(ctx, cli);
    const r = run("lint", resolve("test/fixtures/lint-project"));
    expect(r.stderr).not.toContain("Assertion failed");
    expect(r.status).toBe(1);
  });

  it("exits 2 on a usage error", (ctx) => {
    requireBuilt(ctx, cli);
    expect(run("bogus").status).toBe(2);
  });
});

describe("built CLI via symlink", { timeout: 30_000 }, () => {
  const cli = resolve("dist/cli.js");

  it("runs the command when launched through a symlink", (ctx) => {
    requireBuilt(ctx, cli);
    const link = join(dir, "gdcorrect.js");
    if (!trySymlink(cli, link)) ctx.skip();
    const r = spawnSync(process.execPath, [link, "validate-project", resolve("test/fixtures/clean-project")], {
      encoding: "utf-8",
    });
    expect(r.stdout).toContain('"findings"');
  });
});
