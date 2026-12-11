# Devpost submission draft: FlagGraph

**Name:** FlagGraph

**Tagline (≤200 chars):** Find stale feature flags and delete the dead code behind them safely. A code graph in Relate follows each
flag's value to every branch it decides, then verifies the cleanup, with no LLM.

**Links**

* Live app (no install): https://saumopal97.github.io/flaggraph/
* Code: https://github.com/SaumoPal97/flaggraph (Apache-2.0, topic `relate`)
* Video: https://youtu.be/1hgLnWzmEm0

**Built with:** relate-db, @relate/relate-wasm, cypher, python, typescript, javascript, tree-sitter, webassembly, mcp,
github-pages, github-actions, remotion, playwright

---

## Inspiration

Feature flags make shipping safe, but once a flag is fully rolled out, nobody goes back. The `if (flag)` stays, the
old code path stays, and every reader has to work out which side is real. Uber wrote about building an in-house
system to clean these up automatically. Most teams have no such system, and "ask an AI to remove the flag" fails in
exactly the cases that matter: the flag's value passes through a config object and a function parameter, and one
other caller still passes a different value.

That is a graph problem: where does this value go, what does it decide, and what loses its last caller.

## What it does

FlagGraph indexes a TypeScript/React codebase into a graph in **Relate** and, for each flag:

1. **Finds stale flags**: flags serving one value for 30+ days (from LaunchDarkly, GrowthBook, Unleash, Grafana's
   toggle registry, or a JSON file), flags read in code but unknown to the service, and flags nobody reads.
2. **Follows the value**: through config fields, call arguments and parameters to every branch it decides, including
   early returns, `&&` guards, ternaries and JSX.
3. **Plans the cleanup** step by step with file and line: inline the value, remove the dead branch, remove the
   parameter, delete functions and components that lose their last caller, remove leftover variables, update tests.
   It stops where a cleanup would be unsafe ("this parameter stays: `replayOrder` passes `!forceLegacy`").
4. **Verifies the result**: after any person or agent makes the edit, `flaggraph verify` rebuilds the graph and runs
   nine deterministic checks (flag gone, other flags intact, edits inside the blast radius, no new orphans, no
   constant branches or parameters, no unused variables, planned deletions done).

It runs in three places on the same engine and the same Cypher:

* **In the browser**: paste any GitHub URL (or put `saumopal97.github.io/flaggraph/` in front of it). The code is
  fetched, parsed with tree-sitter and analysed by Relate compiled to WebAssembly, all in the tab. No server, nothing
  uploaded.
* **On the command line**: `pip install`, then `flaggraph stale`, `plan`, `verify`.
* **In any coding agent over MCP**: Cursor, VS Code/Copilot, Codex, Windsurf, Claude Code. `flaggraph setup`
  detects the agent. The agent edits; FlagGraph plans and checks. No model is used inside FlagGraph itself.

**Explore the graph itself**: each flag's value flow is an interactive Relate graph. Drag and zoom it, hover a box
to trace its connections, and click one to see its real source with the deleted, edited and flag-reading lines
highlighted, the plan steps that touch it, its relationships in Relate, and a link to those exact lines on GitHub at
the analysed commit.

**Verify a pull request**: paste a PR link and FlagGraph builds the graph before and after it in the browser,
infers which flag was retired and at which value, and runs the same checks.

## Real results (all reproducible, method in `examples/`)

* **Grafana** publishes its whole toggle registry. With Grafana's real flag state: **30 shipped toggles are still
  checked in the frontend; removing them deletes 876 lines** across 11 owning teams. The biggest,
  `dashboardNewLayouts`, leaves 781 dead lines in 51 files, including the 470-line old dashboard toolbar. Checked by
  hand against the source.
* **Unleash** (a feature-flag company's own UI, 4,877 files): what-if plans for all 44 flags it reads, in ~5 s.
* **Real merged PRs**: Copilot's Unleash #11686 removed a flag but left `FavoriteIconCell` with no callers (it is
  still in Unleash today); a bot-written cleanup, #11739 (−2,419 lines), left `StrategyVariants` used only by its own
  test. (Both could in principle be used from Unleash's closed-source enterprise code; FlagGraph sees only the
  public repository.)

## How we built it, and how it uses Relate

The graph is the product. Nodes: `Flag`, `File`, `Function`, `Branch`, `ConfigField`, `Param`, `Team`.
Relationships: `READS_FLAG`, `FLOWS_TO`, `GUARDS`, `IN`, `CALLS {arms, args}`, `REFERENCES`, `PARAM_OF`,
`READS_FIELD`, `DEFINES`, `MENTIONS_FLAG` (tests that set a flag), `OWNED_BY` (CODEOWNERS).

* **Embedded, in-process**: the CLI and MCP server use `relate-db` (Python); the web app uses `@relate/relate-wasm`.
  One single-file store per repo (`.flaggraph/graph.rl`), no database server.
* **Identical Cypher in two engines**: a test (`tests/test_parity.py`) runs the Python and browser engines on the
  same code and fails if any plan or verify result differs, including on all 84 Unleash flags.
* **Relate features doing real work**: variable-length paths (`(:Flag)-[:FLOWS_TO*0..12]->(x)`) to follow a value
  through fields and parameters; `all()` / `any()` list predicates over relationship lists to find functions whose
  every caller is dead (iterated to a fixpoint); `UNWIND` batch writes for 300k-relationship graphs; multi-type
  patterns (`[:CALLS|REFERENCES]`); `UNION`.
* The web app shows every Cypher query it runs ("Under the hood"), plus a query console.

Parsing is tree-sitter (Python bindings and web-tree-sitter). Releases, changelog fragments, ruff, CI on
Linux/macOS/Windows and Python 3.11–3.13, and tag-driven releases follow Neo4j's open-source conventions.

## Challenges we ran into

* Real code reads flags in many shapes: SDK calls, `config.featureToggles.x`, `FlagKeys.X` constants and enums,
  wrapper hooks, `React.lazy` imports, two components with the same name. Each real repo exposed a gap, and each
  fix is now a test fixture.
* Being wrong is worse than being incomplete. The first Grafana run counted a localStorage helper as a flag read; a
  first PR run blamed pre-existing `x || false` idioms on the PR and treated renames as deletions. All fixed,
  each with a test.
* Fitting Grafana's graph (9,779 files) into a browser tab: the web app loads the part of the graph around the
  flags, with plans computed by the CLI on the full graph.

## Accomplishments we're proud of

* Real findings in real, well-maintained codebases, checked by hand.
* The same engine in a browser tab, a CLI and an agent, proven identical by a test.
* Verification that catches what both humans and AI agents miss, without an LLM.

## What we learned

A code graph turns "is this safe to delete?" into a query. An embedded graph database that also runs in the browser
means that query can run wherever the developer already is.

## What's next

More languages (Python, Go, Java via tree-sitter), a GitHub Action that comments plans and verify results on PRs,
and live flag state from more providers.

## Use of AI

FlagGraph's analysis uses no LLM. The project was built with Claude Code (Anthropic) as a coding assistant: it wrote
most of the code, tests and docs under the author's direction, and drove the headless dry runs in which a coding
agent applied FlagGraph's plans. The demo video's narration is synthesized text-to-speech; the screen recordings are of the real app. No
employer, client or production data was used; the real-world runs use public open-source repositories.
