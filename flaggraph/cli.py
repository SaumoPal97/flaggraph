"""flaggraph: find stale feature flags and plan their removal with a code graph in Relate."""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
from pathlib import Path

from rich.console import Console
from rich.table import Table

from . import __version__, analysis
from .config import load_settings
from .indexer import build_from_settings
from .store import open_db, write_graph
from .verify import verify

console = Console()
DEFAULT_DB = ".flaggraph/graph.rl"


def _settings(args, repo: str | None = None):
    return load_settings(
        repo or args.repo,
        flags=args.flags,
        accessors=args.accessor,
        include=args.include,
        stale_days=args.stale_days,
        flag_objects=args.flag_object,
    )


def _db_path(args) -> Path:
    return Path(args.db) if args.db else Path(args.repo) / DEFAULT_DB


def cmd_index(args) -> int:
    s = _settings(args)
    t0 = time.perf_counter()
    g = build_from_settings(s)
    path = _db_path(args)
    write_graph(g, path).close()
    counts = ", ".join(f"{len(v)} {k}" for k, v in sorted(g.nodes.items()))
    rels = sum(len(v) for v in g.rels.values())
    console.print(
        f"[green]Indexed[/] {s.repo} -> {path} in {time.perf_counter() - t0:.1f}s\n  {counts}, {rels} relationships"
    )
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
        t.add_column(c, overflow="fold", no_wrap=c == "flag")
    colors = {"stale": "red", "missing": "magenta", "active": "green", "recent": "yellow"}
    for f in data:
        t.add_row(
            f["key"],
            f"[{colors.get(f['status'], 'white')}]{f['status']}[/]",
            str(f["value"]),
            "" if f["rollout"] is None else f"{f['rollout']}%",
            "" if f["days_unchanged"] is None else f"{f['days_unchanged']}d",
            str(f["reads"]),
        )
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
        t.add_column(c, overflow="fold", no_wrap=c == "flag")
    for r in report:
        verdict = (
            "partial: other callers"
            if r["blocked"]
            else ("unreferenced" if r["verdict"].startswith("no references") else r["verdict"])
        )
        t.add_row(
            r["key"],
            str(r["value"]).lower(),
            "missing" if r["status"] == "missing" else f"{r['days_unchanged']}d",
            str(r["dead_lines"]),
            str(r["files"]),
            ", ".join(r["owners"]),
            verdict,
        )
    console.print(t)
    return 0


def cmd_plan(args) -> int:
    db = open_db(_db_path(args))
    assume = None if args.assume is None else args.assume == "true"
    p = analysis.plan(db, args.flag, assume=assume)
    if args.json:
        print(json.dumps(p, indent=2, default=str))
        return 0
    what_if = "  [yellow](what-if: retired at this value)[/]" if p.get("assumed") else ""
    console.print(
        f"\n[bold]{p['flag']}[/]  status={p['status']}  always={p['value']}  -> [bold]{p['verdict']}[/]{what_if}"
    )
    for c in p.get("chain", []):
        hops = [f"[cyan]{k}[/] {n}" for n, k in zip(c["path"], c["kinds"], strict=False)]
        console.print("  flow: " + "  ->  ".join(hops))
    for i, s in enumerate(p.get("steps", []), 1):
        loc = f" [dim]{s['file']}:{s.get('line', '')}[/]" if s.get("file") else ""
        console.print(f"  {i}. {s['text']}{loc}")
    if p.get("steps") and p["verdict"] == "clean up":
        console.print(
            f"  [green]~{p['dead_lines']} dead lines[/] across {len(p['files'])} files; "
            f"owners: {', '.join(p['owners']) or 'none'}"
        )
    return 0


def cmd_verify(args) -> int:
    before = open_db(_db_path(args))
    after_repo = Path(args.after)
    s = _settings(args)
    s.repo = after_repo
    tmp = Path(tempfile.mkdtemp(prefix="flaggraph-")) / "after.rl"
    after = write_graph(build_from_settings(s), tmp)
    assume = None if args.assume is None else args.assume == "true"
    res = verify(before, after, after_repo, args.flag, assume=assume)
    if args.json:
        print(json.dumps(res, indent=2))
    else:
        console.print(f"\n[bold]verify {args.flag}[/] ({after_repo})")
        for c in res["checks"]:
            mark = {"ok": "[green]PASS[/]", "fail": "[red]FAIL[/]", "warn": "[yellow]WARN[/]"}[c["severity"]]
            console.print(f"  {mark} {c['check']:<22} {c['detail']}")
        console.print(
            "[green]ready for human review[/]" if res["passed"] else "[red]not ready: fix the failures above[/]"
        )
    return 0 if res["passed"] else 1


def cmd_export(args) -> int:
    from .export import export

    db = open_db(_db_path(args))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    data = export(db, repo_name=args.name or Path(args.repo).resolve().name, scope=args.scope, plans=not args.no_plans)
    out.write_text(json.dumps(data, separators=(",", ":"), default=str))
    console.print(f"[green]wrote[/] {out}")
    return 0


def cmd_import(args) -> int:
    from .providers import convert

    data = json.loads(Path(args.file).read_text())
    out = convert(args.provider, data, args.environment)
    Path(args.out).write_text(json.dumps(out, indent=2))
    single = sum(1 for f in out["flags"] if f["served_value"] is not None)
    console.print(
        f"[green]wrote[/] {args.out}: {len(out['flags'])} flags, {single} serve a single value in {args.environment}"
    )
    return 0


def cmd_setup(args) -> int:
    from .setup_agent import setup

    res = setup(Path(args.repo), agent=args.agent, github_action=args.github_action, portable=args.portable)
    if args.agent == "auto":
        found = ", ".join(f"{a} ({why})" for a, why in res["detected"].items()) or "none (writing Cursor config)"
        console.print(f"Detected: {found}")
    for agent, written in res["configured"].items():
        for w in written:
            console.print(f"[green]{agent}[/] wrote {w}")
    for agent, why in res["skipped"].items():
        console.print(f"[yellow]{agent}[/] skipped: {why}")
    console.print(
        "\nNext: run [bold]flaggraph index[/] here, then ask your agent:\n"
        '  "Use the flaggraph tools to find the stalest feature flag, remove it by its plan, and verify it."'
    )
    if args.github_action:
        console.print(
            "For the workflow, add a CLAUDE_CODE_OAUTH_TOKEN secret (from `claude setup-token`) "
            "or an ANTHROPIC_API_KEY secret to the GitHub repo."
        )
    return 0


def cmd_mcp(args) -> int:
    from .mcp_server import serve

    serve(_settings(args), _db_path(args))
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="flaggraph", description=__doc__)
    ap.add_argument("--version", action="version", version=f"flaggraph {__version__}")
    ap.add_argument("--repo", default=".", help="repository to analyse (default: .)")
    ap.add_argument("--db", help=f"Relate store (default: <repo>/{DEFAULT_DB})")
    ap.add_argument("--flags", help="flag-state export (default: <repo>/flags.json or .flaggraph.toml)")
    ap.add_argument("--accessor", action="append", help="extra flag-reading function name (repeatable)")
    ap.add_argument(
        "--flag-object", action="append", help="object whose properties are flags, e.g. appFlags (repeatable)"
    )
    ap.add_argument("--include", action="append", help="folder to index, relative to the repo (repeatable)")
    ap.add_argument("--stale-days", type=int, help="days unchanged before a flag counts as stale (default 30)")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("index", help="parse the repo + flags into the graph").set_defaults(fn=cmd_index)
    sub.add_parser("flags", help="list every flag and its state").set_defaults(fn=cmd_flags)
    sub.add_parser("stale", help="stale flags ranked by dead code").set_defaults(fn=cmd_stale)
    p = sub.add_parser("plan", help="step-by-step cleanup plan for one flag")
    p.add_argument("flag")
    p.add_argument(
        "--assume",
        choices=["true", "false"],
        help="plan the retirement at this value, even if the flag is still rolling out",
    )
    p.set_defaults(fn=cmd_plan)
    v = sub.add_parser("verify", help="check a cleaned-up copy of the repo against the plan")
    v.add_argument("flag")
    v.add_argument("--after", required=True, help="path to the repo after cleanup")
    v.add_argument("--assume", choices=["true", "false"], help="value the flag was retired at (code-only mode)")
    v.set_defaults(fn=cmd_verify)
    e = sub.add_parser("export", help="write the graph as JSON for the web viewer")
    e.add_argument("--out", default="viewer/data.json")
    e.add_argument("--name", help="repository name shown in the viewer")
    e.add_argument(
        "--scope",
        choices=["full", "relevant"],
        default="full",
        help="relevant: only what the flag views need (for large repos)",
    )
    e.add_argument("--no-plans", action="store_true", help="omit per-flag plans (the web app computes them live)")
    e.set_defaults(fn=cmd_export)
    i = sub.add_parser("import", help="convert a flag service's API export to flags.json")
    i.add_argument("provider", choices=["launchdarkly", "growthbook", "unleash", "grafana"])
    i.add_argument("file", help="JSON returned by the provider's API")
    i.add_argument("--environment", default="production")
    i.add_argument("--out", default="flags.json")
    i.set_defaults(fn=cmd_import)
    sub.add_parser("mcp", help="run the MCP server (stdio) for coding agents").set_defaults(fn=cmd_mcp)
    su = sub.add_parser("setup", help="register the MCP server with your coding agents (auto-detected)")
    su.add_argument(
        "agent",
        nargs="?",
        default="auto",
        choices=["auto", "cursor", "vscode", "claude-code", "codex", "windsurf", "claude-desktop"],
    )
    su.add_argument("--github-action", action="store_true", help="also add a weekly cleanup workflow")
    su.add_argument("--portable", action="store_true", help="use `flaggraph` from PATH in .mcp.json")
    su.set_defaults(fn=cmd_setup)
    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
