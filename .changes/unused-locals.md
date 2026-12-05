### Added

- Plans include `remove_local` steps when the cleanup leaves a variable without a use: the variable that held
  the flag value, or a config object that was only read for the flag (`const cfg = loadConfig();`). Found by a
  real agent dry run, where the leftover passed every existing check.
- `flaggraph verify` has a ninth check, `no_unused_locals`.
