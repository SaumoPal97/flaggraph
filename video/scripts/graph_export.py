"""Export the demo graph from the committed Relate store for the video's graph scene.

Run from the repository root: .venv/bin/python video/scripts/graph_export.py
Reads examples/acme-shop/.flaggraph/graph.rl (the persistent store) and writes video/src/graph.json.
"""

import json
from pathlib import Path

import relate

from flaggraph import analysis

STORE = "examples/acme-shop/.flaggraph/graph.rl"
FLAG = "legacy-tax-engine"
FLOW_QUERY = (
    "MATCH p = (:Flag {key: $key})-[:FLOWS_TO*0..12]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function) "
    "RETURN [n IN nodes(p) | n.id] AS ids"
)

db = relate.connect(STORE)
rows = lambda q, p=None: [dict(r) for r in db.execute(q, p or {})]  # noqa: E731

nodes = rows(
    "MATCH (n:Entity) RETURN n.id AS id, [l IN labels(n) WHERE l <> 'Entity'][0] AS label, "
    "coalesce(n.name, n.key, n.id) AS name"
)
edges = rows("MATCH (a:Entity)-[r]->(b:Entity) RETURN a.id AS source, type(r) AS type, b.id AS target")
flow = sorted({i for r in rows(FLOW_QUERY, {"key": FLAG}) for i in r["ids"]})
plan = analysis.plan(db, FLAG)
orphans = plan.get("orphans", [])
reader_ids = [
    r["id"] for r in rows("MATCH (f:Function)-[:READS_FLAG]->(:Flag {key: $key}) RETURN f.id AS id", {"key": FLAG})
]

out = {
    "store": STORE,
    "flag": FLAG,
    "flag_id": next(n["id"] for n in nodes if n["label"] == "Flag" and n["name"] == FLAG),
    "nodes": nodes,
    "edges": edges,
    "flow": flow,
    "readers": reader_ids,
    "orphans": orphans,
    "dead_lines": plan.get("dead_lines"),
}
Path("video/src/graph.json").write_text(json.dumps(out, indent=1))
print(len(nodes), "nodes", len(edges), "edges; flow", flow, "orphans", orphans, "readers", reader_ids)
