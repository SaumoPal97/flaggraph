# Contributing to FlagGraph

Thanks for helping. Issues and pull requests are both welcome.

## Set up

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"
make check      # ruff lint + format check + tests
```

## Before you open a pull request

* `make check` passes (CI runs the same checks on Linux, macOS and Windows).
* User-visible changes add a fragment in [`.changes/`](.changes/README.md); do not edit `CHANGELOG.md` directly.
* New analysis behaviour comes with a test: a few lines of TypeScript in a temporary repo and an
  assertion on the plan (see `tests/test_react.py`).
* Decisions that shape the design get a short record in [`docs/adr/`](docs/adr/).

## Reporting a wrong plan

FlagGraph is a static analysis, so most bugs reproduce with a handful of lines. Please include the
snippet, the flag's state, the command, and what the plan should have said.

## Releases

`python scripts/collect_changes.py X.Y.Z`, bump `version` in `pyproject.toml` and
`flaggraph/__init__.py`, merge, then push the tag `vX.Y.Z`. The release workflow checks the tag
against the package version and publishes the GitHub release with the changelog section as notes.
