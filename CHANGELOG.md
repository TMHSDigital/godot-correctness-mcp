# Changelog

All notable changes to godot-correctness-mcp will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.4.0] - 2026-11-29

### Added

- `lint_project`, `validate_scenes`, `validate_project_config`, `validate_registries` and `project_report` take `maxFindings` (default 500), `offset` and `summary`. A response whose findings all fit is unchanged; otherwise findings are cut to the requested window and a `page` object gives `total`, `truncated` and `nextOffset`, while severity counts stay complete. `summary: true` returns counts per rule, severity and file instead of findings. On large untyped projects these tools used to return tens of megabytes (#129)
- `--files` and `--changed-since` work with every check command, not just `lint`, and the MCP project tools take matching `files` and `changedSince` arguments. Scene checks cover the given scenes plus every scene that attaches a given script; `project.godot` checks run only when it is given (input actions are still checked in the given scripts); registry checks cover the given `.tres` files. Ignored paths are reported on stderr (CLI) or in `ignoredFiles` (MCP), and a run where no given path is checked fails (#121)
- `gdcorrect lint --fix --dry-run` prints the fixes as a unified diff and writes nothing. The new `apply_fixes` MCP tool returns the same diffs per file (a dry run by default) and writes only with `dryRun: false`; it accepts `files`/`changedSince`, `rules` and `baseline`. It is the only tool that can change files (#122)
- A JSON Schema for `godot-correctness.config.json` ships in the package at `schema/config.schema.json`. It lists every rule id, the severities, and the `removed-api-usage` options, so editors autocomplete and validate the config; the example config points at it (#124)
- Godot 4.6 (4.6.3) and 4.7 (4.7.2) symbol databases. The API tools, `api_diff` (now 4.6 -> 4.7 by default) and `removed-api-usage` cover 4.4 through 4.7. `lint` output adds `apiVersion` (the data version checked against) and `apiVersionNote` when it differs from the version `project.godot` declares; `--format pretty` prints the note. A project on another major version (5.x) skips `removed-api-usage` instead of being checked against 4.x data. The package grows by about 600 KB (#120)
- A reusable GitHub Action: `uses: TMHSDigital/godot-correctness-mcp@v0`. It runs the gdcorrect version matching the action tag, prints inline pull-request annotations by default, and takes `command`, `path`, `fail-on`, `format`, `baseline`, `files`, `changed-since`, and `sarif` (writes and uploads a SARIF report to code scanning). CI runs the action against the package built from each commit (#125)

### Changed

- MCP tool results are compact JSON instead of indented, roughly halving large responses (#129)
- `stringly-nodepath` no longer offers an auto-fix: rewriting `get_node("A/B")` to `$A/B` keeps the same hard-coded path. Its suggestion now points to an exported `Node`/`NodePath` or a `%UniqueName` node (#109)
- `gdcorrect lint --fix --baseline` leaves findings that are in the baseline alone and only fixes new ones (#109)
- `report` and the scene, project and registry checks read each project file once per run: the uid index is built once and shared, and scripts, `project.godot` and registry resources go through the per-run cache. The process-wide script cache is gone, so a long-running MCP server no longer keeps scripts from earlier calls. On a 3000-script benchmark, file reads drop from 17,203 to 6,502 and `report` from about 10.2 s to 6.5 s (#126)
- `report` parses each script once: node-path validation reuses the lint pass's syntax trees instead of parsing attached scripts again, and finds path literals through the shared node index. On the same benchmark `report` drops from about 6.0 s to 5.2 s (#127)

### Fixed

- `gdcorrect lint --fix` no longer stops at the first file it cannot write (read-only or locked): it reports each such file, writes the rest, and exits 2. `apply_fixes` returns an error that lists the failed files and what was written (#111)
- `scene-node-path-missing` and `scene-connection-method-missing` resolve a scene's scripts the way Godot does (uid first, then path), so a script `ext_resource` with a stale `path` but a valid `uid` is still checked (#110)
- `project-input-action-undefined` no longer flags input-action calls that only appear inside a multi-line `"""` or `'''` string, such as a help text (#145)

## [0.3.0] - 2026-11-29

### Added

- `--format github` prints GitHub Actions workflow-command annotations (`::error file=...,line=...,col=...,title=<rule>::<message>`, with `info` as `::notice`), so findings show inline on pull requests without SARIF upload or code scanning (#123)

### Changed

- `gdcorrect lint --fix` re-lints only the files it rewrote instead of the whole project (#130)
- Subtree walks reuse the per-tree node index, and `delta-misuse` scans each function once instead of twice. On a 300-file benchmark `delta-misuse` drops from about 765 ms to 374 ms (#128)
- `--baseline` no longer replaces the CLI's JSON payload with a generic `{ root, findings, count, baselined, staleBaselineEntries }`. Each command keeps its own shape (for example `report` keeps its categories, `registryEntries` and severity counts, and `lint` keeps `godotVersion` and `fileCount`), with baselined findings removed, counts recomputed, and `baselined`/`staleBaselineEntries` added. The CLI and the MCP tools now build payloads through one module, so their JSON is identical. `validate-registries` / `validate_registries` gain a `count` field. A relative `--baseline` path still resolves against the current directory, while the MCP `baseline` argument resolves against the project root; both are now documented (#103)

### Fixed

- `missing-onready` no longer offers an auto-fix for exported members: combining `@onready` with `@export` changes when the inspector value applies, so exported members are flagged without a fix. The rule also looks past comments between `@onready` and the declaration, so it no longer adds a duplicate tag (#100)
- `removed-api-usage` no longer fails the run when `options.fromVersion` equals the target version inferred from `project.godot`; it skips the comparison instead, and the error for an invalid `fromVersion` says when the target was inferred (#101)
- `scene-node-path-missing` no longer checks `$Path` and `get_node()` literals inside inner classes against the outer script's scene node (#105)
- SARIF artifact URIs are percent-encoded (spaces, `#`, `%`, non-ASCII). When the project is on a different drive from the working directory, the URI is an absolute `file:` URI with no `uriBaseId` (#104)
- `gdcorrect rules` rejects flags that only apply to the check commands (`--fail-on`, `--fix`, `--files`, `--changed-since`, `--baseline`, `--write-baseline`) with exit 2. Findings and baseline entries are sorted by code unit rather than the machine's locale, so output and written baselines are the same on every machine (#109)
- A bare `# gdcorrect-ignore` on a line that uses a node path or an input action is no longer reported as `unused-suppression` by the lint pass, which cannot see the scene and project findings it silences. The `scene-node-path-missing` suggestion now names the rule in the directive (#102)
- `gdcorrect-ignore` text on a line inside a multi-line `"""` or `'''` string is no longer treated as a suppression directive (#144)
- `delta-misuse` no longer reports absolute `position`/`rotation` assignments in `_process` (`position = get_global_mouse_position()`). Only `+=`/`-=`, or `=` from the current value, count as frame-rate dependent (#107)
- `gdcorrect lint --baseline` with `--files` or `--changed-since` no longer counts baseline entries for unlinted files as stale (#106)

## [0.2.0] - 2026-11-08

### Added

- Inline suppression comments: `# gdcorrect-ignore[rule]`, `# gdcorrect-ignore-file[rule]`, with `unused-suppression` reporting (#33)
- `gdcorrect --format sarif` emits SARIF 2.1.0 for GitHub code scanning annotations (#34)
- `gdcorrect --write-baseline` / `--baseline` so existing projects can gate CI on new findings only (#53)
- `project-input-action-undefined`: flags input action names used in scripts that are not defined in `project.godot` (#50)
- Scene checks `scene-missing-sub-resource-id`, `scene-node-parent-missing`, and `scene-connection-method-missing`; ExtResource refs inside `[sub_resource]` sections are now checked too (#52)
- `uid://` references resolve through `.uid` sidecars, `.import` files, and scene headers: new `scene-ext-resource-path-stale`, `scene-ext-resource-uid-mismatch`, and `scene-ext-resource-uid-unknown` checks, and `uid://` main scenes and autoloads are validated (#35)
- `removed-api-usage` lint rule: flags engine API removed (or call arity broken) in a target Godot version, using the symbol DBs (#36)
- `scene-node-path-missing`: literal `$Path` / `get_node()` paths are checked against the scenes that attach the script (#54)
- `removed-api-usage` reads its target version from `project.godot` (`config/features`), so it works with no config; `lint` output reports `godotVersion` (#91)
- `list_rules` MCP tool and `gdcorrect rules [projectPath]`: every rule id with its default and per-project settings (#94)
- Optional `baseline` argument on `lint_project`, the `validate_*` tools, and `project_report` (#95)
- Machine-applicable fixes: `fix` in JSON, `fixes` in SARIF, and `gdcorrect lint --fix` (`missing-onready`, plain `get_node("A/B")` to `$A/B`) (#96)
- `gdcorrect --fail-on error|warning|info|none`, `--help`, `--version` (#92, #76)
- `gdcorrect lint --files` / `--changed-since <git-ref>` to lint only named or changed files (#93)
- `registry-dir-missing`: `registryDirs` entries that do not exist or lie outside the project are reported; `res://` prefixes are accepted (#63)

### Fixed

- `removed-api-usage` no longer counts comments as call arguments or override parameters, so multi-line calls and overrides with interleaved comments get the correct arity (#108)
- `--changed-since` includes tracked and untracked paths containing non-ASCII characters, quotes, tabs, or newlines (#99)
- `gdcorrect lint --files` reports each path that matches no included script (missing, outside the project root, excluded, or not a `.gd` file) on stderr, resolves paths against the project root as well as the current directory, and matches on-disk casing. **Behavior change:** when none of the `--files` paths match (and `--changed-since` is not given), the run exits 2 instead of passing, so a pre-commit hook that passes every staged file should filter to `*.gd` first (#98)
- The example config sets `registryDirs` to `[]`, so copying it into a fresh project no longer reports a missing `resources/registries` (#114)
- `gdcorrect` exits 2 for a nonexistent project directory instead of reporting a clean run
- Added `THIRD_PARTY_NOTICES.md` (shipped in the npm package) with the MIT notices for the bundled tree-sitter-gdscript grammar and Godot API data (#26)
- `delta-misuse` no longer flags acceleration or damping (`velocity += get_gravity() * delta`, `velocity.x = move_toward(...)`), including Godot's own CharacterBody templates (#58)
- `gdcorrect` no longer exits 127 on Windows after parsing some scripts (#59)
- Inherited scenes: children added under base-scene nodes are no longer reported as `scene-node-parent-missing` (#60)
- `rules` config (enable/severity) and inline suppressions now apply to scene, project, and registry findings; the documented `# gdcorrect-ignore[scene-node-path-missing]` no longer produces `unused-suppression` (#62)
- Unknown rule ids and rule-config keys in the config are rejected instead of silently ignored (#63)
- `missing-onready` accepts `@onready` on the line above the declaration (#64)
- `scene-connection-method-missing` finds methods declared with same-line annotations (`@rpc func ...`) (#65)
- `uid://` resolution is shared by scenes, registry scripts, and autoloads: registry scripts with a stale path but valid uid resolve, and unknown-uid autoloads are reported (#66)
- Quoted `project.godot` keys (`"move left"={...}`) are parsed, so such input actions are no longer flagged as undefined (#67)
- Unknown CLI options, missing option values, and extra arguments exit 2 instead of being ignored (#68)
- Input actions built at runtime (`prefix + "_jump"`) are no longer flagged (#69)
- API lookup: kind-filtered and de-duplicated suggestions, inherited `Owner.member` queries, `api_diff` suggestions, and no crash on names like `constructor` (#70)
- `gdcorrect-ignore` text inside a string literal no longer suppresses findings (#81)
- `await null` is reported by `await-misuse` (#80)
- Resolved `res://` paths outside the project root count as missing and are never read
- Scene and resource parsing stays fast on malformed input

### Changed

- `include` now scopes every `.gd` check (lint, node paths, input actions), not just lint (#87)
- Releases are tagged only after CI passes on the commit, and publishing runs the full CI gates (#71)
- Faster lint and project reports: rules share one AST traversal, project files are walked and read once per run, and connection checks cache scripts (#85, #86, #87)
- `server_info` reports the API pillar available when any pinned symbol DB is present (#89)
- Baseline files are validated; `fromVersion` for `removed-api-usage` is validated (#89)
- `zod` upgraded to 4.x (#77)
- SECURITY.md points to GitHub private vulnerability reporting (#72)
- ESLint (typescript-eslint) runs in CI; CI also smoke-tests the packed npm artifact (#90, #84)

## [0.1.2] - 2026-11-03

### Fixed

- The MCP server and `gdcorrect` now run when launched through npm's bin symlinks (Linux/macOS `npx` and global installs previously exited 0 without doing anything) (#31)
- README and docs CI snippets use `npx -y -p @tmhs/godot-correctness-mcp gdcorrect ...` so they run the CLI rather than the MCP server (#32)
- Parsed tree-sitter trees are freed after linting, so long-running servers no longer grow WASM memory; a failed grammar load can be retried (#38)
- `validate_scenes` checks `ExtResource` references in node `instance=` attributes and nested inside arrays/dictionaries (#37)
- Multi-line values report their first line; duplicate unquoted ext_resource ids are named in the message (#55)
- Tool failures return `isError: true`; nonexistent project roots fail clearly (#40)
- `lint_file` loads config from the project root (nearest ancestor with `godot-correctness.config.json` or `project.godot`) and reports project-relative paths, matching `lint_project` (#39)

### Changed

- Invalid config files report the file and the offending key; unknown top-level keys are rejected
- `lint_project` prunes excluded directories instead of walking them, and always skips `.git/` and `.godot/` (#41)
- Scene tool JSON includes `root`, matching the CLI output
- Tools are registered with `registerTool` and carry read-only annotations; version and kind enums derive from the pinned version list (#47)
- `@modelcontextprotocol/sdk` floor raised to `^1.32.2` (#42)
- Node.js 22 or newer is required (Node 20 is end-of-life); CI runs Node 22/24 on Ubuntu and Windows (#43, #44)
- `mcp-tools.json` is generated with `npm run generate:tools` and checked by a test (#48)

## [0.1.1] - 2026-11-03

### Changed

- Publish via npm trusted publishing (OIDC) from `publish.yml`; first publish validates the trusted publisher connection

## [0.1.0] - 2026-07-19

### Added

- stdio MCP server with the `server_info` health tool
- GDScript linting via a committed tree-sitter grammar: `lint_file` and `lint_project` with 8 rules (`delta-misuse`, `get-node-in-process`, `missing-onready`, `untyped-declaration`, `await-misuse`, `stringly-nodepath`, `connect-without-disconnect`, `float-grid-equality`) and `godot-correctness.config.json`
- Cross-version API tools for Godot 4.4 and 4.5 from committed symbol databases: `api_symbol_lookup`, `api_class_summary`, `api_diff`
- Scene, project, and registry analysis: `validate_scenes`, `validate_project_config`, `validate_registries`, `project_report`
- `gdcorrect` CLI (`lint`, `validate-scenes`, `validate-project`, `validate-registries`, `report`) with CI exit codes and `json`/`pretty` output
- `skill://` MCP resources with curated Godot 4.x guidance
- CI/CD workflows (ci, release, publish, drift-check, pages, stale, label-sync) and a GitHub Pages site
