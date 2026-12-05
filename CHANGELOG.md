# Changelog

All notable changes to FlagGraph are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Unreleased changes live as fragments in [`.changes/`](.changes/README.md).

## [Unreleased]

## [0.2.0] — 2026-12-06

### Added

- `flaggraph setup claude-code` writes `.mcp.json` and a `flag-cleanup` skill into a repository, so
  Claude Code (on a subscription or an API key) can plan, edit and verify a flag removal; with
  `--github-action` it also adds a weekly cleanup workflow built on `anthropics/claude-code-action`.
- `flaggraph import launchdarkly|growthbook|unleash` turns a provider's API export into `flags.json`.
- Flag reads from the common SDKs are recognised out of the box (Unleash, LaunchDarkly, GrowthBook,
  PostHog, Statsig, OpenFeature, Flagsmith); `--accessor` or `.flaggraph.toml` adds your own wrappers.
- `.flaggraph.toml` per-repo settings (`flags`, `include`, `accessors`, `stale_days`).
- `flaggraph plan <flag> --assume true|false` plans a retirement before it happens.
- React and real-world TypeScript patterns: `flag && <X />` guards, early returns
  (`if (!flag) return null;` makes the rest of the block dead), JSX components as call edges,
  identifier references, default imports, path-alias imports, and `React.lazy(() => import(...))`
  including the `.then((m) => ({ default: m.Named }))` form.
- `flaggraph export --scope relevant` keeps a large repository's viewer export small.
- A real-world run on the Unleash frontend (4,877 files, indexed in about 5 seconds), with spot checks.
- Web app: Overview, Flags, flag detail (plan, value flow, affected code) and a Cypher workbench,
  all running on Relate's WebAssembly build; published to GitHub Pages.
- CI (lint, tests on Linux/macOS/Windows, fresh-install smoke test), release workflow, Dependabot.

### Fixed

- A flag guarding an `&&` expression with no else was described as "keep the else branch".

## [0.1.0] — 2026-12-06

### Added

- Indexer: TypeScript repository + flag-service export into a Relate graph of flags, value flow,
  branches, calls, parameters, config fields, tests and CODEOWNERS teams.
- `flaggraph stale`, `plan`, `verify` (eight deterministic checks), `mcp` (MCP server for coding agents).
- Browser viewer backed by Relate WebAssembly.
