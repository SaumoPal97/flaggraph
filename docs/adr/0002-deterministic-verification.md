# ADR-0002: Verify cleanups with graph diffs, not an LLM reviewer

Status: accepted · 2026-12-06

## Context

Uber's AutoClean runs one reviewer agent per correctness property ("CodeCourt"). Agents that clean
up flags make predictable mistakes: touching other flags, stopping half-way (`if (false)` left
behind, a parameter that is always `true`), deleting too little or too much.

## Decision

`flaggraph verify` re-indexes the changed code and compares it with the graph from before the change.
Eight checks are plain queries: the flag is gone, other flags are read as often as before, every
changed function is inside the flag's blast radius, nothing was added, no constant parameters or
constant branches remain, nothing lost its callers without being deleted, and the planned deletions
happened.

## Consequences

The checks are free, fast, repeatable and explainable, and an agent can call them in a loop through
MCP. They do not judge business intent; a human reviewer still decides whether the flag should go.
