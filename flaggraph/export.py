"""Dump the graph and every flag's plan as one JSON file for the browser viewer.

The viewer loads `nodes` and `links` into Relate's WebAssembly build, so every
query in the page runs against a real Relate database in the browser tab.
"""

from __future__ import annotations

from . import analysis
from .store import rows


def export(db) -> dict:
    nodes = rows(db, """MATCH (n:Entity)
                        RETURN [l IN labels(n) WHERE l <> 'Entity'][0] AS label, properties(n) AS props""")
    rels = rows(db, """MATCH (a:Entity)-[r]->(b:Entity)
                       RETURN a.id AS source, b.id AS target, type(r) AS type, properties(r) AS props""")
    flags = analysis.flag_overview(db)
    return {
        "nodes": nodes,
        "links": rels,
        "flags": flags,
        "stale": analysis.stale_report(db),
        "plans": {f["key"]: analysis.plan(db, f["key"]) for f in flags},
    }
