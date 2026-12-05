"""MCP server: gives a coding agent the flag graph as tools.

The agent does the editing; the graph supplies the context a grep cannot
(who else calls this, where does the value go, what dies) and checks the
result afterwards.
"""

from __future__ import annotations

import re
import tempfile
from pathlib import Path

from mcp.server.mcpserver import MCPServer

from . import analysis
from .config import Settings
from .indexer import build_from_settings
from .store import open_db, rows, write_graph
from .verify import verify

INSTRUCTIONS = """FlagGraph knows this repository's feature flags and the code graph around them.
Workflow for cleaning up a flag:
1. stale_flags() to pick a flag, then cleanup_plan(flag) for the exact steps.
2. Before deleting or changing a function, call function_context(name) to see every caller and test.
3. Make the edits. Only touch what the plan lists; never edit other flags.
4. Call verify_cleanup(flag). Fix every FAIL and call it again until it passes.
Use graph_query(cypher) for anything else (read-only Cypher over the graph)."""

WRITE_WORDS = re.compile(r"\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|INSERT|FOREACH|LOAD)\b", re.I)


def build_server(settings: Settings, db_path: Path) -> MCPServer:
    repo = settings.repo
    if not db_path.exists():
        write_graph(build_from_settings(settings), db_path).close()
    db = open_db(db_path)
    server = MCPServer(name="flaggraph", instructions=INSTRUCTIONS)

    @server.tool()
    async def list_flags() -> list[dict]:
        """Every flag: status (stale / active / recent / missing), value it always serves, code reads."""
        return analysis.flag_overview(db)

    @server.tool()
    async def stale_flags() -> list[dict]:
        """Flags safe to remove, ranked by how much dead code their removal deletes."""
        return analysis.stale_report(db)

    @server.tool()
    async def cleanup_plan(flag: str) -> dict:
        """Step-by-step removal plan for one flag: what to inline, which branch dies, which parameters,
        config fields and functions go, which tests change, and who owns the files."""
        return analysis.plan(db, flag)

    @server.tool()
    async def function_context(name: str) -> list[dict]:
        """Callers, callees, flags read, owning team and tests for every function with this name."""
        return rows(
            db,
            """
            MATCH (f:Function {name: $name})
            OPTIONAL MATCH (c:Function)-[k:CALLS]->(f)
            WITH f, collect(DISTINCT {caller: c.name, file: c.file, line: k.line, args: k.args,
                                      test: c.is_test}) AS callers
            OPTIONAL MATCH (f)-[:CALLS]->(g:Function)
            WITH f, callers, collect(DISTINCT g.name) AS callees
            OPTIONAL MATCH (f)-[:READS_FLAG]->(fl:Flag)
            WITH f, callers, callees, collect(DISTINCT fl.key) AS flags
            OPTIONAL MATCH (:File {path: f.file})-[:OWNED_BY]->(t:Team)
            RETURN f.id AS id, f.file AS file, f.start AS start, f.end AS end, f.params AS params,
                   f.exported AS exported, t.name AS owner, flags, callees,
                   [c IN callers WHERE c.caller IS NOT NULL] AS callers""",
            {"name": name},
        )

    @server.tool()
    async def verify_cleanup(flag: str) -> dict:
        """Re-index the working tree and check the cleanup of `flag` against the original graph:
        flag gone, other flags untouched, edits inside the blast radius, nothing half-done."""
        tmp = Path(tempfile.mkdtemp(prefix="flaggraph-")) / "after.rl"
        after = write_graph(build_from_settings(settings), tmp)
        try:
            return verify(db, after, repo, flag)
        finally:
            after.close()

    @server.tool()
    async def graph_query(cypher: str) -> list[dict]:
        """Run a read-only Cypher query. Labels: Flag, Function, Param, ConfigField, Branch, File, Team.
        Relationships: READS_FLAG, FLOWS_TO, GUARDS, IN, CALLS, PARAM_OF, READS_FIELD, DEFINES,
        OWNED_BY, MENTIONS_FLAG."""
        if WRITE_WORDS.search(cypher):
            raise ValueError("graph_query is read-only")
        return [
            {
                k: (str(v) if not isinstance(v, (str, int, float, bool, list, dict, type(None))) else v)
                for k, v in r.items()
            }
            for r in rows(db, cypher)
        ][:200]

    return server


def serve(settings: Settings, db_path: Path) -> None:
    build_server(settings, db_path).run("stdio")
