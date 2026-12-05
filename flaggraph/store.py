"""Write a FlagGraph into a Relate store and read it back."""

from __future__ import annotations

import shutil
from pathlib import Path

import relate

from .indexer import Graph

BATCH = 2000


def open_db(path: str | Path):
    return relate.connect(str(path))


def write_graph(g: Graph, path: str | Path, fresh: bool = True):
    path = Path(path)
    if fresh and path.exists():
        shutil.rmtree(path) if path.is_dir() else path.unlink()
    path.parent.mkdir(parents=True, exist_ok=True)
    db = open_db(path)
    db.execute("CREATE INDEX entity_id IF NOT EXISTS FOR (n:Entity) ON (n.id)")
    for label, rows in g.nodes.items():
        for i in range(0, len(rows), BATCH):
            db.execute(f"UNWIND $rows AS r CREATE (n:Entity:{label}) SET n = r",
                       {"rows": rows[i:i + BATCH]})
    for rtype, rows in g.rels.items():
        payload = [{"s": r["s"], "t": r["t"],
                    "p": {k: v for k, v in r.items() if k not in ("s", "t")}} for r in rows]
        for i in range(0, len(payload), BATCH):
            db.execute(
                f"UNWIND $rows AS r MATCH (a:Entity {{id: r.s}}), (b:Entity {{id: r.t}}) "
                f"CREATE (a)-[x:{rtype}]->(b) SET x = r.p",
                {"rows": payload[i:i + BATCH]})
    return db


def rows(db, query: str, params: dict | None = None) -> list[dict]:
    return [dict(r) for r in db.execute(query, params or {})]
