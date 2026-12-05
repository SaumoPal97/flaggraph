# Change fragments

Every user-visible change adds one small markdown file here instead of editing `CHANGELOG.md`
directly (the same convention [Relate](https://github.com/relatedb/relate/tree/main/.changes) uses),
so parallel pull requests never conflict on the changelog.

Name it `<issue-or-pr-number>-<short-slug>.md` and use Keep a Changelog headings:

```markdown
### Fixed

- `if (!flag) return null;` now marks the code after the early return as dead.
```

At release time `python scripts/collect_changes.py X.Y.Z` folds the fragments into `CHANGELOG.md`
and deletes them; tagging `vX.Y.Z` then publishes the GitHub release with that section as notes.
