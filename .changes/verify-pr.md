### Added

- **Verify a pull request in the browser** (web app, "Verify a PR"): paste a PR URL; FlagGraph downloads the base
  branch and the files the PR changed, builds both graphs in Relate (WASM), infers which flag was removed and the
  value it was retired at, and runs the nine checks. On Unleash's own merged flag-cleanup PRs it finds components
  the cleanups left behind with no callers (`FavoriteIconCell` after #11686, `StrategyVariants` after #11739).
- `flaggraph verify --assume true|false` for repositories without flag state (code-only).
- Plan steps that delete a whole branch carry `dead_start` / `dead_end`.

### Changed

- `no_constant_branches` reports only constant conditions the change introduced (per-file `const_lines` in the
  graph), not pre-existing idioms such as `x || false`.
- `stays_in_scope` recognises renames: a deleted function whose body reappears unchanged under another name
  (`NewEditChange` -> `EditChange`). Function hashes no longer include the function's name.
