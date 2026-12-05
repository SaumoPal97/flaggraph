# Real-world run: Grafana's frontend, with Grafana's real flag state

[Grafana](https://github.com/grafana/grafana) publishes its whole feature-toggle registry in the repository
(`pkg/services/featuremgmt/toggles_gen.json`): 507 toggles, each with its stage (experimental, preview, GA,
deprecated), its default value, its owning team, and for some a deletion date. That makes it a rare public
codebase where "which flags are stale" is not a guess.

`flags.json` here is that registry converted with `flaggraph import grafana`:

* **GA and on by default**, or **deprecated**: everyone gets the default unless an operator overrides it in
  `grafana.ini`, so FlagGraph treats it as serving that value.
* **Marked for deletion** (`deletionTimestamp`): serves its default; Grafana itself has scheduled its removal.
* **Experimental and preview**: still varying, never cleaned up.

Grafana does not publish when a toggle became GA, so "unchanged for" counts from the toggle's creation date.

## Reproduce

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/grafana/grafana.git
cd grafana && git sparse-checkout set --no-cone '/public/app/' '/packages/' '/.github/CODEOWNERS' \
  '/pkg/services/featuremgmt/toggles_gen.json' && cd ..

flaggraph import grafana grafana/pkg/services/featuremgmt/toggles_gen.json --out examples/grafana/flags.json
flaggraph --repo grafana --flags examples/grafana/flags.json --include public/app --include packages index
flaggraph --repo grafana stale
flaggraph --repo grafana plan dashboardNewLayouts
```

Run against Grafana `main` at commit `d28dade` (2026-12-05).

## Results

| | |
|---|---|
| Files indexed | 9,779 (`public/app`, `packages`) |
| Graph | 33,890 functions, 447 flag-decided branches, ~295,000 relationships |
| Toggles that serve one value (GA on by default, deprecated, or marked for deletion) | 117 |
| ... still read in the frontend | 30, owned by 11 teams plus `@grafanabot` (from CODEOWNERS) |
| Dead code their removal deletes | 876 lines |
| Toggles marked for deletion that are still read in the frontend | 0: Grafana's own clean-up process has already handled those |

The largest is **`dashboardNewLayouts`** (GA, on by default): 781 lines across 51 files.

## Spot checks against the source

* **`dashboardNewLayouts` (always `true`)**: `NavToolbarActions` renders
  `hasNewToolbar ? <new toolbar> : <AppChromeUpdate actions={<ToolbarActions …/>} />`, where `hasNewToolbar`
  comes from `isDashboardNewLayoutsEnabled()`, an in-house wrapper around
  `getFeatureFlagClient().getBooleanValue(FlagKeys.DashboardNewLayouts, true)`. The old `ToolbarActions`
  (470 lines) is reachable only from the dead branch, and so are `ShareButton` and `ExportButton`, which only
  the old toolbar renders. Correct.
* **`grafana.logLevelInference` (deprecated, default `false`)**: in `getLogLevel`,
  `if (!enabled) return LogLevel.unspecified;` always fires, so the 18 lines of level parsing after it are dead,
  and the `enabled` variable goes with them. Grafana already marks the function `@deprecated`. Correct.

## What this run taught the analysis

Grafana's frontend reads flags three ways, and supporting them made FlagGraph more general:

1. **Flag objects**: `config.featureToggles.someToggle`, `featureToggles['a.b']` and
   `const { a, b } = config.featureToggles`. Objects named `*featureToggles` / `*FeatureFlags` are recognised;
   others with `flag_objects` in `.flaggraph.toml`.
2. **Key constants**: `getBooleanValue(FlagKeys.DashboardNewLayouts, true)`, resolved through
   `const FlagKeys = { … }` (or a TypeScript `enum`). PostHog-style `FEATURE_FLAGS.X` works the same way.
3. **Wrapper functions**: a function whose body only returns a flag read (`isDashboardNewLayoutsEnabled()`,
   or Grafana's generated `useFlagX()` hooks) is treated as a flag read wherever it is called.

The first run also caught a false positive: Grafana's localStorage helper `store.getBool('…')` matched a
generic `getBool` accessor. `getBool` is no longer built in.

The web app's Grafana workspace holds the part of the graph around the flags (the full graph is too large for
a browser tab) together with the plans the CLI computed on the full graph.
