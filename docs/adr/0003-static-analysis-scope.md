# ADR-0003: A focused flow analysis instead of a type checker

Status: accepted · 2026-12-06

## Context

Full TypeScript semantics need the compiler. Feature-flag values, though, travel through a small set
of shapes: local variables, object-literal config fields, call arguments, parameters, `if`,
ternaries, `&&` guards and early returns.

## Decision

Parse with tree-sitter and follow only those shapes. Anything the analysis cannot follow becomes a
blocker in the plan ("this parameter stays: another caller passes a computed value"), never a guess.

## Consequences

Indexing is fast and needs no project build or `node_modules`. Values passed through classes,
stored closures or dynamic property access are not followed yet; plans stay conservative there.
