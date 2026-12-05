# Real-world run: the Unleash frontend

[Unleash](https://github.com/Unleash/unleash) is an open-source feature-flag platform, and its own web UI is full of feature flags (`useUiFlag('…')`). That makes it a good stress test: 4,877 TypeScript/TSX files, React components, hooks, lazy-loaded modules, path-alias imports and two components that share a name.

Unleash Cloud's real flag settings live in Unleash's own private instance, so this run is a **what-if**: each flag is assumed to be retired at its open-source default from [`src/lib/types/experimental.ts`](https://github.com/Unleash/unleash/blob/main/src/lib/types/experimental.ts), with the date its definition last changed taken from `git blame`. It shows what FlagGraph would plan on a real codebase. It is not a claim about what Unleash ships or should delete.

Nothing from the Unleash repository (AGPL-3.0) is copied here; `flags.json` holds flag names, defaults and dates only.

## Reproduce

```bash
git clone --filter=blob:none --sparse https://github.com/Unleash/unleash.git
cd unleash && git sparse-checkout set frontend/src src/lib/types && cd ..

python examples/unleash/make_flags.py unleash > examples/unleash/flags.json   # ~minutes: blame on a partial clone

flaggraph --repo unleash --flags examples/unleash/flags.json \
          --include frontend/src --accessor useUiFlag index
flaggraph --repo unleash stale
flaggraph --repo unleash plan searchDocsWidget
flaggraph --repo unleash plan singlePageStrategyForm --assume true
```

Run against Unleash `main` at commit `ece8b08` (2026-12-04).

## Results

| | |
|---|---|
| Files indexed | 4,877 (`frontend/src`) |
| Graph | 9,276 functions, 4,310 parameters, 95 flag-decided branches, ~36,800 relationships |
| Index time | ~5 s on a laptop (Apple Silicon), ~670 MB peak memory |
| Flags read in the frontend | 44 distinct flags, 93 reads |
| Read in the frontend but absent from the open-source flag registry | 17 (these may be defined by the closed-source enterprise server, so FlagGraph reports them as `missing` and a human decides) |

## Spot checks against the source

Each of these was read line by line in the Unleash code:

* **`searchDocsWidget` (retire at `false`)**: two ternaries in `AppShell` collapse to their `else` side; in `SearchDocsButton`, `if (!searchDocsWidgetEnabled) return null;` always fires, so the rest of the component is dead. Knock-on: `searchDocsTracking`, plus `SearchDocs` and `SearchDocsChat`, which are only reached through `lazy(() => import(...))` from the dead code. 74 lines across 4 files (including the two variables that held the flag). Correct.
* **`showUserDeviceCount` (retire at `false`)**: the extra table column `...(showUserDeviceCount ? [...] : [])` collapses to `[]`, and `UserSessionsCell` (only used in that column) can go. Correct.
* **`singlePageStrategyForm` (retire at `true`, `--assume true`)**: the plan deletes the old form path, `LegacyStrategyFormBody`, `LegacyStrategyVariants`, `LegacyFeatureStrategyType`, `LegacyFlexibleStrategy` and their helpers: 883 lines across 26 files. Unleash has two different components named `FeatureStrategySegment` (a legacy one and a new one); FlagGraph follows each import to the right file, deletes the legacy one when retiring at `true` and the new one when retiring at `false`.

## What this run taught the analysis

The first run exposed two gaps, both fixed before these numbers:

1. `if (!flag) return null;` was treated like an ordinary `if`. Early returns now make the rest of the block the implicit `else`, so "always fires" correctly marks the code after it as dead.
2. Components loaded with `React.lazy(() => import(...))`, including the `.then((m) => ({ default: m.Named }))` form, were invisible. They are now resolved to the module they load.
