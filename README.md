# FlagGraph

[![CI](https://github.com/SaumoPal97/flaggraph/actions/workflows/ci.yml/badge.svg)](https://github.com/SaumoPal97/flaggraph/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**Find stale feature flags, see exactly what their removal deletes, and let a coding agent clean them up safely, using a code graph in [Relate](https://github.com/relatedb/relate).**

**Live demo: [saumopal97.github.io/flaggraph](https://saumopal97.github.io/flaggraph/)** (runs entirely in your browser on Relate's WebAssembly build; switch the workspace to see the real-world Unleash run)

Feature flags are how teams ship safely: wrap a feature in `if (flags.isEnabled("new-checkout"))`, roll it out, roll back if it breaks. After the rollout, the flag and the dead code path behind it usually stay in the codebase for good. Uber [wrote about this](https://www.uber.com/us/en/blog/ai-code-cleanup/): their in-house AutoClean has removed more than 16,000 stale flags and over 1,000,000 lines of code.

Their post names the hard part. Replacing the flag call with `true` is mechanical. Deciding what else can go is not, because the value travels

```
flag  ->  config field  ->  call argument  ->  parameter  ->  if / ternary / && / early return  ->  code only that branch used
```

and any other caller along the way can keep code alive. Those are graph questions, so FlagGraph builds the graph, for any team, with any flag tool.

## What it does

| Command | |
|---|---|
| `flaggraph stale` | Flags that serve one value and have not changed in 30+ days, ranked by how much dead code their removal deletes, with owning teams. Also flags read in code but deleted from the flag service, and flags nothing reads. |
| `flaggraph plan <flag>` | The removal plan: what to inline, which branch dies, which parameters and config fields go, which functions lose their last caller, which tests change, and what blocks a full cleanup. `--assume true` plans a retirement before you flip the switch. |
| `flaggraph verify <flag> --after <repo>` | Re-indexes the changed code and checks it against the original graph, deterministically ([below](#verification-without-an-llm)). |
| `flaggraph setup claude-code` | Wires the MCP server and a cleanup skill into a repo for Claude Code ([below](#use-it-from-claude-code)). |
| `flaggraph import <provider> export.json` | Converts a LaunchDarkly, GrowthBook or Unleash export into `flags.json`. |
| `flaggraph mcp` | The MCP server: `stale_flags`, `cleanup_plan`, `function_context`, `verify_cleanup`, `graph_query`. |
| [`viewer/`](viewer/) | The web app: overview, flag table, per-flag plan, value-flow diagram and a Cypher workbench, all on Relate in the browser. |

## Try it in two minutes

Python 3.11+. No server, no account, no API key.

```bash
git clone https://github.com/SaumoPal97/flaggraph && cd flaggraph
python3 -m venv .venv && . .venv/bin/activate
pip install -e .

flaggraph --repo examples/acme-shop index
flaggraph --repo examples/acme-shop stale
flaggraph --repo examples/acme-shop plan new-checkout-pipeline
flaggraph --repo examples/acme-shop plan legacy-tax-engine
```

The same web app as the live demo, locally: `make viewer`, then open http://127.0.0.1:8765.

`examples/acme-shop` is a small TypeScript store with eight flags and the hard cases on purpose:

* **`new-checkout-pipeline`** is Uber's example: read in `loadConfig`, stored in `cfg.useNewPipeline`, passed into `processOrder(order, useNewPipeline)`. But the support tool `replayOrder` also calls `processOrder` with `!forceLegacy`, so a grep-and-delete would remove a pipeline support still uses. FlagGraph inlines the flag, drops the config field, and keeps the parameter, naming the caller that blocks it.
* **`legacy-tax-engine`** has served `false` for 229 days. Its branch dies, and so do `legacyTax` and `roundCents`, which only that branch called: 11 lines and a test file to update.
* **`recommendations-v2`** passes through two parameters before its `if`; both parameters go.
* **`search-autocomplete`** was deleted from the flag service but is still read in code, so it always gets its fallback.
* **`one-click-reorder`** (50% A/B test) and **`holiday-promo-2026`** (rolled out 5 days ago) are left alone.

## Real-world run: the Unleash frontend

[Unleash](https://github.com/Unleash/unleash)'s own web UI reads its feature flags with `useUiFlag('…')`: 4,877 TypeScript files with React components, hooks, lazy-loaded modules and path aliases. FlagGraph indexes it in about **5 seconds**. In a what-if run (each flag retired at its open-source default), the plans were checked line by line against the source; for example, finishing the `singlePageStrategyForm` rollout (`--assume true`) deletes the legacy form path, 879 lines across 26 files, correctly telling apart two different components that are both called `FeatureStrategySegment`. Details, numbers and how to reproduce: [`examples/unleash`](examples/unleash/).

## Works with your flag tool

**Reading flags in code.** Calls of the form `name("flag-key", fallback?)` are recognised for the common SDKs out of the box: Unleash (`isEnabled`, `useFlag`), LaunchDarkly (`boolVariation`, `variation`), GrowthBook (`isOn`, `useFeatureIsOn`), PostHog (`isFeatureEnabled`, `useFeatureFlagEnabled`), Statsig (`checkGate`), OpenFeature (`getBooleanValue`, `useBooleanFlagValue`) and Flagsmith (`hasFeature`). Your own wrapper is one setting away:

```toml
# .flaggraph.toml in the repo root
accessors = ["useUiFlag"]          # added to the built-in list
include = ["frontend/src"]          # folders to index (default: everything)
flags = "flags.json"
stale_days = 30
```

**Flag state.** FlagGraph needs, per flag, whether it is on, the value everyone gets (if only one) and when it last changed. Export it from your provider's API and convert it:

```bash
curl -H "Authorization: $LD_API_KEY" "https://app.launchdarkly.com/api/v2/flags/default?env=production" > ld.json
flaggraph import launchdarkly ld.json --environment production      # also: growthbook, unleash
```

The converters follow each provider's documented API shape and are covered by fixture tests; anything they cannot classify (targeting rules, partial rollouts) is treated as still varying and never cleaned up. Any other source works too: write `flags.json` in the format of [`examples/acme-shop/flags.json`](examples/acme-shop/flags.json).

## Use it from Claude Code

```bash
cd your-repo
flaggraph setup claude-code        # writes .mcp.json and .claude/skills/flag-cleanup/SKILL.md
flaggraph index
claude                             # then: "Use the flag-cleanup skill to remove the stalest feature flag"
```

Claude Code runs on your own Claude subscription or API key; FlagGraph itself calls no LLM. The skill makes the agent follow the plan, check `function_context` before deleting anything, and call `verify_cleanup` until every check passes.

**Continuous cleanup, AutoClean style.** `flaggraph setup claude-code --github-action` also adds [`.github/workflows/flaggraph-cleanup.yml`](flaggraph/templates/flaggraph-cleanup.yml): every week it picks the stale flag with the most dead code, has Claude Code remove it through [`anthropics/claude-code-action`](https://github.com/anthropics/claude-code-action), runs `flaggraph verify`, and opens a pull request with the plan and the checks. Add a `CLAUDE_CODE_OAUTH_TOKEN` secret (from `claude setup-token`, to run on a Pro/Max subscription) or an `ANTHROPIC_API_KEY` secret.

## How the graph works

`flaggraph index` parses every `.ts`/`.tsx` file with tree-sitter and follows boolean values through variables, object-literal config fields, call arguments and parameters, and records every `if`, ternary, `&&` guard and early return they decide. It writes one Relate store (`.flaggraph/graph.rl`):

```
(:Flag)-[:FLOWS_TO]->(:ConfigField)-[:FLOWS_TO]->(:Param)-[:GUARDS]->(:Branch)-[:IN]->(:Function)
(:Function)-[:READS_FLAG]->(:Flag)            (:Function)-[:CALLS|REFERENCES {arms}]->(:Function)
(:Function)-[:READS_FIELD]->(:ConfigField)    (:Param)-[:PARAM_OF]->(:Function)
(:File)-[:DEFINES]->(:Function)               (:File)-[:OWNED_BY]->(:Team)          (from CODEOWNERS)
(:File)-[:MENTIONS_FLAG]->(:Flag)             (test files that set a flag)
```

Plans are Cypher over that graph. "Follow the value":

```cypher
MATCH p = (:Flag {key: $key})-[:FLOWS_TO*0..12]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function)
RETURN [n IN nodes(p) | coalesce(n.name, n.key)] AS flow, b.condition, fn.name
```

"Which functions lose their last caller once the dead branches go" (iterated until nothing changes):

```cypher
MATCH (c:Function)-[k:CALLS|REFERENCES]->(g:Function) WHERE NOT c.is_test
WITH g, collect({caller: c.id, arms: k.arms}) AS calls
WHERE all(x IN calls WHERE x.caller IN $dead_callers OR any(a IN x.arms WHERE a IN $dead_arms))
RETURN g
```

## Verification without an LLM

Uber's AutoClean sends each diff through one reviewer agent per correctness property. Several of those properties are graph questions, so FlagGraph answers them deterministically by comparing the graph before and after the change:

| Check | Fails when |
|---|---|
| `flag_removed` | code or tests still read or set the flag |
| `other_flags_intact` | any other flag is read more or less often than before (intent drift) |
| `stays_in_scope` | a changed or deleted function is outside the flag's blast radius |
| `no_new_functions` | the cleanup added code |
| `no_constant_params` | a parameter is left that every caller sets to the same literal |
| `no_constant_branches` | `if (false)` or `true ? a : b` is left behind |
| `no_new_orphans` | a function lost all its callers but was not deleted |
| `planned_deletions` | functions the plan said would die still exist (warning) |

A sloppy cleanup of `legacy-tax-engine` that also "tidied" another flag, left `if (false)` behind and kept the dead helper fails three checks and warns on a fourth; the correct cleanup passes all eight (`tests/test_verify.py`).

## Limitations

A focused flow analysis, not a type checker ([ADR-0003](docs/adr/0003-static-analysis-scope.md)). It follows boolean flag values through the shapes above in TypeScript/TSX; values passed through classes, stored closures or dynamic property access are not followed yet, and other languages are not supported yet. Anything it cannot follow becomes a blocker in the plan, never a guess.

## Relate features used

* **Embedded Python API** (`relate-db`): the indexer writes the graph in-process; every plan and check is Cypher.
* **Single-file store** (`.flaggraph/graph.rl`), one per repository.
* **Cypher**: variable-length paths, `all()`/`any()` list predicates, `UNWIND` batch writes, list properties on relationships, `UNION`, multi-type relationship patterns.
* **MCP**: FlagGraph is an MCP server over the embedded store, for Claude Code and other agents.
* **WebAssembly** (`@relate/relate-wasm`): the web app loads the graph into Relate in the browser; every diagram, table and console query runs there.

## Development

```bash
pip install -e ".[dev]"
make check          # ruff lint + format check + pytest (CI runs it on Linux, macOS and Windows)
```

Conventions follow Relate's: [Keep a Changelog](CHANGELOG.md) with change fragments in [`.changes/`](.changes/README.md), decision records in [`docs/adr/`](docs/adr/), CI with a fresh-install smoke test, tag-driven releases. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Built with

tree-sitter + tree-sitter-typescript (parsing), Relate (graph), rich (terminal), the MCP Python SDK. Inspired by Uber's AutoClean write-up; no Uber code is used. The Unleash run analyses Unleash's public source; nothing from it is copied here.

**AI assistance:** built with substantial help from Claude (Anthropic) via Claude Code, for design discussion, code generation and testing. All code was reviewed and run by the author.

## License

Apache-2.0
