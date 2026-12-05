# Changelog

All notable changes to FlagGraph are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Unreleased changes live as fragments in [`.changes/`](.changes/README.md).

## [Unreleased]

## [0.4.0] — 2026-12-06

### Added

- `flaggraph setup codex` and `flaggraph setup windsurf` (global configs, backed up first; never touched by
  plain `flaggraph setup`).
- Flag objects: `config.featureToggles.x`, `featureToggles['a.b']` and `const { a } = config.featureToggles`
  (objects named `*featureToggles` / `*FeatureFlags`, more via `flag_objects` or `--flag-object`).
- Flag key constants: `getBooleanValue(FlagKeys.X, …)` resolved through object-literal constants and enums.
- Wrapper functions that only return a flag read (`isNewNavEnabled()`, generated `useFlagX()` hooks) count as
  flag reads where they are called.
- `flaggraph import grafana` for Grafana's toggle registry, and a Grafana workspace in the web app with real
  flag state: 30 shipped toggles still read in the frontend, 876 dead lines.
- README screenshots (Grafana overview, value flow, Under the hood) and a GIF of verifying a pull request.
- Shareable plan links: `saumopal97.github.io/flaggraph/github.com/owner/repo#/flag/<key>` analyses the repo and
  opens that flag's plan; every flag page has a **Copy link** button (GitHub and example workspaces).
- Plans include `remove_local` steps when the cleanup leaves a variable without a use: the variable that held
  the flag value, or a config object that was only read for the flag (`const cfg = loadConfig();`). Found by a
  real agent dry run, where the leftover passed every existing check.
- `flaggraph verify` has a ninth check, `no_unused_locals`.
- **Verify a pull request in the browser** (web app, "Verify a PR"): paste a PR URL; FlagGraph downloads the base
  branch and the files the PR changed, builds both graphs in Relate (WASM), infers which flag was removed and the
  value it was retired at, and runs the nine checks. On Unleash's own merged flag-cleanup PRs it finds components
  the cleanups left behind with no callers (`FavoriteIconCell` after #11686, `StrategyVariants` after #11739).
- `flaggraph verify --assume true|false` for repositories without flag state (code-only).
- Plan steps that delete a whole branch carry `dead_start` / `dead_end`.

### Changed

- Agent integration is tool-neutral: the Set up page and README lead with "any MCP client", with Cursor,
  VS Code (Copilot), Codex, Windsurf, Claude Code and Claude Desktop as equal examples. The copied prompt is
  a plain instruction to use the flaggraph MCP tools instead of a Claude-specific skill.
- Web app typography (Public Sans, JetBrains Mono) and tighter tables; long owner lists collapse to
  "first team +N" with the full list on hover.
- `no_constant_branches` reports only constant conditions the change introduced (per-file `const_lines` in the
  graph), not pre-existing idioms such as `x || false`.
- `stays_in_scope` recognises renames: a deleted function whose body reappears unchanged under another name
  (`NewEditChange` -> `EditChange`). Function hashes no longer include the function's name.

### Fixed

- Plan steps come out in a fixed order (file, line) in both engines, independent of file-walk order.
- Under the hood no longer shows "0 ms" for the Cypher stage of prebuilt snapshots, whose ranking the CLI computed.

### Removed

- `getBool` is no longer a built-in flag accessor: it matched generic helpers such as Grafana's localStorage
  `store.getBool`. Add it with `--accessor getBool` if your SDK uses it.

## [0.3.0] — 2026-12-06

### Added

- The web app analyses repositories itself: paste a GitHub URL (or put `saumopal97.github.io/flaggraph/` in front
  of one), or choose a local folder. Files go from GitHub or your disk into tree-sitter and Relate, both compiled
  to WebAssembly, in the tab. A port of the indexer and analysis (`viewer/engine/`) runs the same Cypher as the CLI;
  `tests/test_parity.py` checks the two engines produce identical plans (all 84 flags of the Unleash run agree).
- Set up page: repository (GitHub URL, local folder, examples), flag tool (detected SDK, detected in-house flag
  functions such as `useUiFlag`, flag state from the repo's `flags.json`, an uploaded LaunchDarkly / GrowthBook /
  Unleash export, or code-only), and coding agent (Claude Code plugin, CLI auto-detect, GitHub Action, Claude
  Desktop, Cursor / VS Code, copy a prompt).
- Code-only mode in the CLI and the web app: without a flag export, flags found in code are `unknown` and any
  retirement can be planned with `plan --assume true|false`.
- `flaggraph setup` with no argument detects Claude Code, Cursor, VS Code and Claude Desktop and configures them;
  `cursor`, `vscode` and `claude-desktop` can also be named.
- Claude Code plugin and marketplace: `/plugin install flaggraph --marketplace SaumoPal97/flaggraph`.
- "Under the hood" page: Relate version, graph size, the pipeline with measured timings, and a log of every
  Cypher statement Relate executed in the tab. Relate is shown in the top bar, sidebar and overview.
- `flaggraph export --no-plans`; the web app computes plans live from the full graph.
- Statsig `useGateValue` is recognised as a flag read.

### Changed

- The "lose their last caller" query only considers functions with a dead incoming call first (same result,
  about 30% faster on large repositories).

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
