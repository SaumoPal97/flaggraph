"""Dump the graph and every flag's plan as one JSON file for the browser viewer.

The viewer loads `nodes` and `links` into Relate's WebAssembly build, so every
query in the page runs against a real Relate database in the browser tab.

scope="full" exports everything. scope="relevant" keeps what the flag views
need (flags, their value flow, decided branches, the functions that read flags,
contain branches or die in a plan, and their direct callers), which keeps a
large repository's export small enough for a web page.
"""

from __future__ import annotations

from datetime import date

from . import analysis
from .store import rows


def _relevant_ids(db, plans: dict) -> set[str]:
    keep = {
        r["id"]
        for r in rows(
            db,
            """MATCH (n:Entity) WHERE n:Flag OR n:Branch OR n:ConfigField OR n:Team
               RETURN n.id AS id
               UNION MATCH (:Flag)-[:FLOWS_TO*1..12]->(x) RETURN DISTINCT x.id AS id
               UNION MATCH (f:Function)-[:READS_FLAG]->(:Flag) RETURN DISTINCT f.id AS id
               UNION MATCH (:Branch)-[:IN]->(f:Function) RETURN DISTINCT f.id AS id""",
        )
    }
    keep.update(
        r["id"]
        for r in rows(
            db,
            "UNWIND $ids AS id MATCH (:Param {id: id})-[:PARAM_OF]->(f:Function) RETURN DISTINCT f.id AS id",
            {"ids": [k for k in keep if k.startswith("param:")]},
        )
    )
    for p in plans.values():
        keep.update(p.get("orphans", []))
        keep.update(p.get("functions", []))
    callers = rows(
        db,
        "UNWIND $ids AS id MATCH (c:Function)-[:CALLS|REFERENCES]->(:Function {id: id}) RETURN DISTINCT c.id AS id",
        {"ids": sorted(keep)},
    )
    keep.update(c["id"] for c in callers)
    files = rows(
        db,
        """UNWIND $ids AS id MATCH (f:File)-[:DEFINES]->(:Function {id: id}) RETURN DISTINCT f.id AS id
           UNION MATCH (f:File)-[:MENTIONS_FLAG]->(:Flag) RETURN DISTINCT f.id AS id""",
        {"ids": sorted(keep)},
    )
    keep.update(f["id"] for f in files)
    return keep


def export(db, repo_name: str = "repository", scope: str = "full", plans: bool = True) -> dict:
    flags = analysis.flag_overview(db)
    all_plans = {f["key"]: analysis.plan(db, f["key"]) for f in flags}
    nodes = rows(db, "MATCH (n:Entity) RETURN [l IN labels(n) WHERE l <> 'Entity'][0] AS label, properties(n) AS props")
    rels = rows(
        db,
        "MATCH (a:Entity)-[r]->(b:Entity) RETURN a.id AS source, b.id AS target, type(r) AS type, properties(r) AS props",
    )
    totals = {
        "files": sum(1 for n in nodes if n["label"] == "File"),
        "functions": sum(1 for n in nodes if n["label"] == "Function"),
        "relationships": len(rels),
    }
    if scope == "relevant":
        keep = _relevant_ids(db, all_plans)
        nodes = [n for n in nodes if n["props"]["id"] in keep]
        rels = [r for r in rels if r["source"] in keep and r["target"] in keep]
    for n in nodes:  # verify-only property; the web app does not need it
        n["props"].pop("body_hash", None)
    out = {
        "repo": repo_name,
        "generated_at": date.today().isoformat(),
        "scope": scope,
        "totals": totals,
        "nodes": nodes,
        "links": rels,
        "flags": flags,
        "stale": analysis.stale_report(db),
    }
    if plans:  # the web app computes plans itself (in Relate WASM); other consumers may want them
        out["plans"] = all_plans
    return out
