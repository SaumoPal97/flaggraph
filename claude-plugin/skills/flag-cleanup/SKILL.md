---
name: flag-cleanup
description: Remove a stale feature flag safely with FlagGraph's code graph (plan, edit, verify). Use when asked to clean up, remove, retire or delete a feature flag, or to find stale flags.
---

# Feature flag cleanup with FlagGraph

FlagGraph has indexed this repository into a Relate graph: every flag read, where its value flows
(config fields, call arguments, parameters), which branches it decides, every caller of every
function, the tests that set flags, and the team that owns each file. Use its MCP tools
(`mcp__flaggraph__*`) instead of grepping.

## Workflow

1. **Pick the flag.** If the user did not name one, call `stale_flags` and propose the top entries
   (most dead code first). Never touch flags whose status is `active` or `recent`.
2. **Get the plan.** Call `cleanup_plan(flag)`. Read every step. If `blockers` is not empty,
   explain them to the user: a blocked parameter stays, only the call site is inlined.
3. **Check before deleting.** Before deleting or changing a function, call `function_context(name)`
   to see every caller, callee and test. If something there is not in the plan, stop and ask.
4. **Edit.** Apply the plan's steps, and only those. Keep the live branch's code as it is; do not
   refactor, rename or reformat anything else. Never change another flag's code.
5. **Verify.** Call `verify_cleanup(flag)`. Fix every `fail` and call it again until it passes.
   A `warn` on `planned_deletions` means a function the plan expected to die is still there:
   delete it or explain why it must stay.
6. **Run the project's own tests** (for example `npm test`) if they exist.
7. **Report.** Summarise: lines removed, files touched, owners to review, the verify checks, and
   the reminder to delete the flag in the flag service after the merge.

For anything else, `graph_query(cypher)` runs read-only Cypher over the graph.
