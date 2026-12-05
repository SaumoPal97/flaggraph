# FlagGraph

**Find stale feature flags, see exactly what their removal deletes, and let a coding agent clean them up safely, using a code graph in [Relate](https://github.com/relatedb/relate).**

Feature flags are how teams ship safely: wrap a new feature in `if (flags.isEnabled("new-checkout"))`, roll it out, roll back if it breaks. The problem comes after the rollout. Once a flag serves the same value to everyone, the flag and the dead code path behind it usually stay in the codebase for good. Uber [wrote about this](https://www.uber.com/us/en/blog/ai-code-cleanup/): their in-house AutoClean system has removed more than 16,000 stale flags and over 1,000,000 lines of code.

Uber's post points at the hard part. Replacing the flag call with `true` is mechanical. Deciding what else can go is not, because the value travels:

```
flag  ->  config field  ->  call argument  ->  function parameter  ->  if/else  ->  helper functions only that branch used
```

and any other caller along the way can keep code alive. Those are graph questions, so FlagGraph builds the graph.

## What it does

| | |
|---|---|
| `flaggraph stale` | Every flag that serves one value and has not changed in 30+ days, ranked by how much dead code its removal deletes, with owning teams. Also: flags still read in code but deleted from the flag service, and flags in the service that no code reads. |
| `flaggraph plan <flag>` | The step-by-step removal plan: what to inline, which branch dies, which parameters and config fields go, which functions are left with no callers, which tests to update, and what blocks a full cleanup. |
| `flaggraph verify <flag> --after <repo>` | Re-indexes the cleaned-up code and checks it against the original graph, deterministically (see below). |
| `flaggraph mcp` | An MCP server so Claude Code, Cursor or any MCP client does the cleanup with the graph as context, then verifies its own work. |
| `viewer/` | A static web page that loads the graph into Relate's WebAssembly build: pick a flag, see where its value goes, run your own Cypher in the browser. |

## Try it in two minutes

Requirements: Python 3.10+. No server, no account, no API key.

```bash
git clone https://github.com/SaumoPal97/flaggraph && cd flaggraph
python3 -m venv .venv && . .venv/bin/activate
pip install -e .

flaggraph --repo examples/acme-shop index      # parse the demo shop + its flag export into a Relate store
flaggraph --repo examples/acme-shop stale      # which flags to remove first
flaggraph --repo examples/acme-shop plan new-checkout-pipeline
flaggraph --repo examples/acme-shop plan legacy-tax-engine
```

Browser viewer (same graph, Relate running as WebAssembly in the tab):

```bash
flaggraph --repo examples/acme-shop export --out viewer/data.json
python3 -m http.server 8765 --directory viewer   # then open http://127.0.0.1:8765
```

## The demo repository

`examples/acme-shop` is a small TypeScript store with eight flags exported from a flag service (`flags.json`, in the shape LaunchDarkly, Unleash or GrowthBook exports have). It contains the hard cases on purpose:

* **`new-checkout-pipeline`**: Uber's example. The flag is read in `loadConfig`, stored in `cfg.useNewPipeline`, passed into `processOrder(order, useNewPipeline)`, and decides an if/else. But an admin tool, `replayOrder`, also calls `processOrder` with `!forceLegacy`. A grep-and-delete would remove the legacy pipeline that support still uses. FlagGraph inlines the flag, removes the config field, and keeps the parameter, naming the caller that blocks it.
* **`legacy-tax-engine`**: a kill switch that has served `false` for 229 days. Its branch dies, and so do `legacyTax` and `roundCents`, which only that branch called. That's 11 dead lines and two test cases to update.
* **`recommendations-v2`**: the value passes through two function parameters before reaching the `if`. Both parameters can be removed because every caller passes the same constant.
* **`search-autocomplete`**: deleted from the flag service but still read in code, so it always gets its fallback `false`. Its code is dead and nobody noticed.
* **`one-click-reorder`** (50% A/B test) and **`holiday-promo-2026`** (rolled out 5 days ago) are left alone.

## How the graph works

`flaggraph index` parses every `.ts`/`.tsx` file with tree-sitter and follows boolean values through local variables, object-literal config fields, call arguments and parameters. It writes this into a Relate store (`.flaggraph/graph.rl`, one file):

```
(:Flag)-[:FLOWS_TO]->(:ConfigField)-[:FLOWS_TO]->(:Param)-[:GUARDS]->(:Branch)-[:IN]->(:Function)
(:Function)-[:READS_FLAG]->(:Flag)          (:Function)-[:CALLS {line, arms, args}]->(:Function)
(:Function)-[:READS_FIELD]->(:ConfigField)  (:Param)-[:PARAM_OF]->(:Function)
(:File)-[:DEFINES]->(:Function)             (:File)-[:OWNED_BY]->(:Team)       (from CODEOWNERS)
(:File)-[:MENTIONS_FLAG]->(:Flag)           (test files that set a flag)
```

The plan is computed with Cypher over that graph, for example "follow the value":

```cypher
MATCH p = (:Flag {key: $key})-[:FLOWS_TO*0..12]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function)
RETURN [n IN nodes(p) | coalesce(n.name, n.key)] AS flow, b.condition, fn.name
```

and "which functions lose their last caller once the dead branches go" (iterated until nothing changes):

```cypher
MATCH (c:Function)-[k:CALLS]->(g:Function) WHERE NOT c.is_test
WITH g, collect({caller: c.id, arms: k.arms}) AS calls
WHERE all(x IN calls WHERE x.caller IN $dead_callers OR any(a IN x.arms WHERE a IN $dead_arms))
RETURN g
```

## Verification without an LLM

Uber's AutoClean sends every diff through "CodeCourt": one reviewer agent per correctness property. Several of those properties are graph questions, so FlagGraph answers them deterministically by comparing the graph before and after the change:

| Check | Fails when |
|---|---|
| `flag_removed` | code or tests still read or set the flag |
| `other_flags_intact` | any other flag is read more or less often than before (intent drift) |
| `stays_in_scope` | a changed or deleted function is outside the flag's blast radius |
| `no_new_functions` | the cleanup added code |
| `no_constant_params` | a parameter is left that every caller sets to the same literal (cleanup stopped too early) |
| `no_constant_branches` | `if (false)` or `true ? a : b` is left behind |
| `no_new_orphans` | a function lost all its callers but was not deleted |
| `planned_deletions` | functions the plan said would die still exist (warning) |

A sloppy cleanup of `legacy-tax-engine` that also "tidied" an unrelated flag, left `if (false)` behind and kept the dead helper fails three checks and warns on a fourth; the correct cleanup passes all eight.

## Use it from a coding agent (MCP)

Add to your project's `.mcp.json` (Claude Code) or your MCP client's config:

```json
{
  "mcpServers": {
    "flaggraph": {
      "command": "/absolute/path/to/.venv/bin/flaggraph",
      "args": ["--repo", "/absolute/path/to/your/repo", "mcp"]
    }
  }
}
```

Tools: `stale_flags`, `cleanup_plan`, `function_context` (every caller, callee, test and owner of a function), `verify_cleanup`, `list_flags`, and `graph_query` (read-only Cypher). Then ask the agent: *"Clean up the legacy-tax-engine flag with flaggraph and verify it."* The agent needs your own model access (for example a Claude subscription or API key in Claude Code); FlagGraph itself calls no LLM.

## Using it on your own repo

1. Export your flags to `flags.json` in the format of `examples/acme-shop/flags.json` (`key`, `on`, `rollout_percent`, `served_value`, `last_changed`).
2. `flaggraph --repo path/to/repo index`, then `stale` and `plan`.
3. If your flag accessor is not one of `isEnabled`, `isFeatureEnabled`, `getBool`, `boolVariation`, `variation`, `useFlag`, it will not be detected yet.

## Limitations

FlagGraph is a focused analysis, not a type checker. It follows boolean flag values through variables, object-literal config fields, call arguments and parameters in TypeScript. It does not follow values through classes, closures stored for later, dynamic property access or other languages yet. Function calls are resolved by name and imports. Anything it cannot follow is reported as a blocker rather than guessed.

## Relate features used

* **Python embedded API** (`relate-db`), with queries running in-process: the indexer writes the graph and every plan and check is Cypher.
* **Single-file store** (`.flaggraph/graph.rl`).
* **Cypher**: variable-length paths, list predicates (`all`, `any`), `UNWIND` batch writes, list properties on relationships, `UNION`.
* **MCP**: FlagGraph is itself an MCP server backed by the embedded store.
* **WebAssembly** (`@relate/relate-wasm`): the viewer loads the graph into Relate in the browser and every diagram and console query runs there.

## Built with

tree-sitter and tree-sitter-typescript (parsing), rich (terminal output), the MCP Python SDK. Inspired by Uber's AutoClean write-up; no Uber code is used.

**AI assistance:** this project was built with substantial help from Claude (Anthropic) via Claude Code: design discussion, code generation and testing. All code was reviewed and run by the author.

## License

Apache-2.0
