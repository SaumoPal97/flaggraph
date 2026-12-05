"""flaggraph: find stale feature flags and plan their removal with a code graph in Relate."""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

from rich.console import Console
from rich.table import Table

from . import analysis
from .indexer import build_graph
from .store import open_db, write_graph
from .verify import verify

console = Console()
DEFAULT_DB = ".flaggraph/graph.rl"


def _db_path(args) -> Path:
    return Path(args.db) if args.db else Path(args.repo) / DEFAULT_DB


def cmd_index(args) -> int:
    repo = Path(args.repo)
    flags = Path(args.flags) if args.flags else repo / "flags.json"
    g = build_graph(repo, flags, stale_days=args.stale_days)
    path = _db_path(args)
    write_graph(g, path)
    counts = ", ".join(f"{len(v)} {k}" for k, v in sorted(g.nodes.items()))
    rels = sum(len(v) for v in g.rels.values())
    console.print(f"[green]Indexed[/] {repo} -> {path}\n  {counts}, {rels} relationships")
    for w in g.warnings:
        console.print(f"  [yellow]warning:[/] {w}")
    return 0


def cmd_flags(args) -> int:
    db = open_db(_db_path(args))
    data = analysis.flag_overview(db)
    if args.json:
        print(json.dumps(data, indent=2, default=str))
        return 0
    t = Table(title="Flags")
    for c in ("flag", "status", "serves", "rollout", "unchanged", "code reads"):
        t.add_column(c)
    colors = {"stale": "red", "missing": "magenta", "active": "green", "recent": "yellow"}
    for f in data:
        t.add_row(f["key"], f"[{colors.get(f['status'], 'white')}]{f['status']}[/]", str(f["value"]),
                  "" if f["rollout"] is None else f"{f['rollout']}%",
                  "" if f["days_unchanged"] is None else f"{f['days_unchanged']}d", str(f["reads"]))
    console.print(t)
    return 0


def cmd_stale(args) -> int:
    db = open_db(_db_path(args))
    report = analysis.stale_report(db)
    if args.json:
        print(json.dumps(report, indent=2, default=str))
        return 0
    t = Table(title="Stale flags, ranked by dead code removed")
    for c in ("flag", "always", "unchanged", "dead lines", "files", "owners", "verdict"):
        t.add_column(c)
    for r in report:
        verdict = r["verdict"] + (" [yellow](partial: other callers)[/]" if r["blocked"] else "")
        t.add_row(r["key"], str(r["value"]).lower(),
                  "missing from service" if r["status"] == "missing" else f"{r['days_unchanged']}d",
                  str(r["dead_lines"]), str(r["files"]), ", ".join(r["owners"]), verdict)
    console.print(t)
    return 0


def cmd_plan(args) -> int:
    db = open_db(_db_path(args))
    p = analysis.plan(db, args.flag)
    if args.json:
        print(json.dumps(p, indent=2, default=str))
        return 0
    console.print(f"\n[bold]{p['flag']}[/]  status={p['status']}  always={p['value']}  -> [bold]{p['verdict']}[/]")
    for c in p.get("chain", []):
        hops = [f"[cyan]{k}[/] {n}" for n, k in zip(c["path"], c["kinds"])]
        console.print("  flow: " + "  ->  ".join(hops))
    for i, s in enumerate(p.get("steps", []), 1):
        loc = f" [dim]{s['file']}:{s.get('line', '')}[/]" if s.get("file") else ""
        console.print(f"  {i}. {s['text']}{loc}")
    if p.get("steps") and p["verdict"] == "clean up":
        console.print(f"  [green]~{p['dead_lines']} dead lines[/] across {len(p['files'])} files; "
                      f"owners: {', '.join(p['owners']) or 'none'}")
    return 0


def cmd_verify(args) -> int:
    before = open_db(_db_path(args))
    after_repo = Path(args.after)
    flags = Path(args.flags) if args.flags else Path(args.repo) / "flags.json"
    tmp = Path(tempfile.mkdtemp(prefix="flaggraph-")) / "after.rl"
    after = write_graph(build_graph(after_repo, flags, stale_days=args.stale_days), tmp)
    res = verify(before, after, after_repo, args.flag)
    if args.json:
        print(json.dumps(res, indent=2))
    else:
        console.print(f"\n[bold]verify {args.flag}[/] ({after_repo})")
        for c in res["checks"]:
            mark = {"ok": "[green]PASS[/]", "fail": "[red]FAIL[/]", "warn": "[yellow]WARN[/]"}[c["severity"]]
            console.print(f"  {mark} {c['check']:<22} {c['detail']}")
        console.print("[green]ready for human review[/]" if res["passed"] else "[red]not ready: fix the failures above[/]")
    return 0 if res["passed"] else 1


def cmd_export(args) -> int:
    from .export import export
    db = open_db(_db_path(args))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(export(db), indent=1, default=str))
    console.print(f"[green]wrote[/] {out}")
    return 0


def cmd_mcp(args) -> int:
    from .mcp_server import serve
    serve(Path(args.repo), _db_path(args))
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="flaggraph", description=__doc__)
    ap.add_argument("--repo", default=".", help="repository to analyse (default: .)")
    ap.add_argument("--db", help=f"Relate store (default: <repo>/{DEFAULT_DB})")
    ap.add_argument("--flags", help="flag-service export (default: <repo>/flags.json)")
    ap.add_argument("--stale-days", type=int, default=30, help="days unchanged before a flag counts as stale")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("index", help="parse the repo + flags into the graph").set_defaults(fn=cmd_index)
    sub.add_parser("flags", help="list every flag and its state").set_defaults(fn=cmd_flags)
    sub.add_parser("stale", help="stale flags ranked by dead code").set_defaults(fn=cmd_stale)
    p = sub.add_parser("plan", help="step-by-step cleanup plan for one flag")
    p.add_argument("flag")
    p.set_defaults(fn=cmd_plan)
    v = sub.add_parser("verify", help="check a cleaned-up copy of the repo against the plan")
    v.add_argument("flag")
    v.add_argument("--after", required=True, help="path to the repo after cleanup")
    v.set_defaults(fn=cmd_verify)
    e = sub.add_parser("export", help="write the graph as JSON for the web viewer")
    e.add_argument("--out", default="viewer/data.json")
    e.set_defaults(fn=cmd_export)
    sub.add_parser("mcp", help="run the MCP server (stdio) for coding agents").set_defaults(fn=cmd_mcp)
    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
