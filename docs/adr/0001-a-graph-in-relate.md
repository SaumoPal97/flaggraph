# ADR-0001: Keep the analysis in a graph, stored in Relate

Status: accepted · 2026-12-06

## Context

Removing a stale flag safely depends on questions about connections: where the flag's value flows
(config fields, arguments, parameters), which branches it decides, who else calls a function, which
functions lose their last caller, which tests set the flag and who owns each file.

## Decision

The indexer writes one property graph per repository, and every plan and check is a Cypher query
over it. Relate stores it because it is embedded (no server to run in CI or on a laptop), keeps the
graph in a single file, and offers the same engine as a Python library, an MCP surface and a
WebAssembly build, so the CLI, the agent tools and the web app all query the same graph.

## Consequences

The analysis logic is mostly readable Cypher (variable-length `FLOWS_TO` paths, `all()`/`any()` over
call arms), and new questions are new queries rather than new code. The graph must fit in memory,
which is comfortable for a front-end of thousands of files (Unleash: ~37k relationships, ~5 s).
