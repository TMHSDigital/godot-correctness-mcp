<!-- standards-version: 1.10.0 -->

# Roadmap

**Current:** see [CHANGELOG.md](CHANGELOG.md). Detailed designs for upcoming work live in [BACKLOG.md](BACKLOG.md) and the [issue tracker](https://github.com/TMHSDigital/godot-correctness-mcp/issues).

## godot-correctness-mcp

### v0.1.x -- Foundation (shipped)

- [x] stdio MCP server with `server_info` health tool
- [x] Pillar 1: GDScript linting via a committed tree-sitter grammar (8 rules, `lint_file`, `lint_project`)
- [x] Pillar 2: cross-version API lookup and diff for Godot 4.4 and 4.5 (`api_symbol_lookup`, `api_class_summary`, `api_diff`)
- [x] Pillar 3: scene / project / registry static analysis (`validate_scenes`, `validate_project_config`, `validate_registries`, `project_report`)
- [x] `gdcorrect` CLI with CI exit codes
- [x] `skill://` MCP resources
- [x] CI/CD workflows and npm trusted publishing
- [x] GitHub Pages site

### v0.2.0 -- Adoption and depth (shipped)

- [x] CI adoption: inline suppressions, SARIF output, baseline files, `--fail-on`, `--changed-since`
- [x] `uid://` reference resolution
- [x] Deeper scene checks: SubResource ids, node parents, `[connection]` targets
- [x] Input action cross-check against `project.godot`
- [x] Removed/changed API lint rule driven by the symbol DB (target version read from `project.godot`)
- [x] Node-path validation against owning scenes
- [x] Machine-applicable fixes (`--fix`, SARIF `fixes`)

### v0.3.0 -- Precision and CI output (shipped)

- [x] `--format github` workflow-command annotations
- [x] Same JSON from the CLI and the MCP tools, with or without a baseline
- [x] False-positive fixes in `delta-misuse`, `removed-api-usage`, node paths, and suppressions

### v0.4.0 -- Scale and workflow (shipped)

- [x] Godot 4.6 and 4.7 symbol databases
- [x] Reusable GitHub Action with inline pull-request annotations
- [x] `--files` / `--changed-since` for every check, in the CLI and the MCP tools
- [x] Fix previews (`--fix --dry-run`) and the `apply_fixes` MCP tool
- [x] Paged MCP responses, a config JSON Schema, and a faster `report`

### Next

- [ ] `signal-callback-arity` lint rule (see BACKLOG.md)

### v1.0.0 -- Stable

- [ ] Stable, documented JSON output contract for tools and CLI
