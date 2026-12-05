### Added

- Flag objects: `config.featureToggles.x`, `featureToggles['a.b']` and `const { a } = config.featureToggles`
  (objects named `*featureToggles` / `*FeatureFlags`, more via `flag_objects` or `--flag-object`).
- Flag key constants: `getBooleanValue(FlagKeys.X, …)` resolved through object-literal constants and enums.
- Wrapper functions that only return a flag read (`isNewNavEnabled()`, generated `useFlagX()` hooks) count as
  flag reads where they are called.
- `flaggraph import grafana` for Grafana's toggle registry, and a Grafana workspace in the web app with real
  flag state: 30 shipped toggles still read in the frontend, 876 dead lines.

### Removed

- `getBool` is no longer a built-in flag accessor: it matched generic helpers such as Grafana's localStorage
  `store.getBool`. Add it with `--accessor getBool` if your SDK uses it.

### Fixed

- Plan steps come out in a fixed order (file, line) in both engines, independent of file-walk order.
