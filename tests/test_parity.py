"""The browser engine (viewer/engine, JavaScript on web-tree-sitter + Relate WASM) must produce exactly
the plans the CLI engine (Python) does. Needs Node and `npm install` in tests/parity; skipped otherwise."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from conftest import DEMO, index
from test_react import FILES, FLAGS

from flaggraph import analysis

PARITY = Path(__file__).parent / "parity"
pytestmark = pytest.mark.skipif(
    not shutil.which("node") or not (PARITY / "node_modules").exists(),
    reason="needs node and `npm install` in tests/parity",
)
FIELDS = [
    "verdict",
    "value",
    "dead_lines",
    "steps",
    "files",
    "owners",
    "functions",
    "tests",
    "blockers",
    "orphans",
    "chain",
]


def js_engine(repo: Path, flags: Path | None, extra: list[str]) -> dict:
    args = ["node", str(PARITY / "run.mjs"), str(repo), str(flags) if flags else "-", ",".join(extra)]
    return json.loads(subprocess.run(args, capture_output=True, text=True, check=True, cwd=PARITY).stdout)


def same(py: dict, js: dict, where: str) -> None:
    for f in FIELDS:
        assert py.get(f) == js.get(f), f"{where}: {f} differs\n python: {py.get(f)}\n js:     {js.get(f)}"


def compare(repo: Path, tmp_path: Path, flags: Path | None, extra: list[str] = ()) -> None:
    from flaggraph.indexer import DEFAULT_ACCESSORS

    db = index(repo, tmp_path, flags=flags or repo / "missing-flags.json", accessors=[*DEFAULT_ACCESSORS, *extra])
    js = js_engine(repo, flags, list(extra))
    py_flags = analysis.flag_overview(db)
    assert [(f["key"], f["status"], f["reads"]) for f in py_flags] == [
        (f["key"], f["status"], f["reads"]) for f in js["flags"]
    ]
    assert analysis.stale_report(db) == js["stale"]
    for f in py_flags:
        same(analysis.plan(db, f["key"]), js["plans"][f["key"]], f["key"])
        for value in (True, False):
            same(
                analysis.plan(db, f["key"], assume=value),
                js["assumed"][f["key"]][str(value).lower()],
                f"{f['key']}={value}",
            )


def test_demo_with_flag_state(tmp_path):
    compare(DEMO, tmp_path, DEMO / "flags.json")


def test_demo_code_only(tmp_path):
    compare(DEMO, tmp_path, None)


def test_react_patterns(tmp_path):
    repo = tmp_path / "app"
    for rel, text in FILES.items():
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_text(text)
    (repo / "flags.json").write_text(json.dumps(FLAGS))
    compare(repo, tmp_path, repo / "flags.json", extra=["useUiFlag"])
    plans = js_engine(repo, repo / "flags.json", ["useUiFlag"])["plans"]
    assert plans["newPanel"]["dead_lines"] > 0 and plans["newBanner"]["orphans"]  # the case is really exercised


def js_verify(before: Path, after: Path, flags: Path, key: str) -> dict:
    out = subprocess.run(
        ["node", str(PARITY / "verify.mjs"), str(before), str(after), str(flags), key],
        capture_output=True,
        text=True,
        check=True,
        cwd=PARITY,
    ).stdout
    return json.loads(out)


def test_verify_matches(demo_copy, tmp_path):
    """The browser's verify gives the same verdict per check as the CLI's, on a good and a sloppy cleanup."""
    from test_verify import CLEAN_TAX, CLEAN_TEST

    from flaggraph.verify import verify

    flags = DEMO / "flags.json"
    before = index(DEMO, tmp_path, "before.rl", flags=flags)
    (demo_copy / "src/tax/calculate.ts").write_text(CLEAN_TAX)
    (demo_copy / "tests/tax.test.ts").write_text(CLEAN_TEST)
    for label in ("good", "sloppy"):
        if label == "sloppy":
            (demo_copy / "src/ui/banner.ts").write_text(
                'export function shippingBanner(): string {\n  return "x";\n}\n'
            )
        after = index(demo_copy, tmp_path, f"{label}.rl", flags=flags)
        py = verify(before, after, demo_copy, "legacy-tax-engine")
        js = js_verify(DEMO, demo_copy, flags, "legacy-tax-engine")
        assert [(c["check"], c["severity"], c["detail"]) for c in py["checks"]] == [
            (c["check"], c["severity"], c["detail"]) for c in js["checks"]
        ], label
        assert py["passed"] == js["passed"] == (label == "good")
