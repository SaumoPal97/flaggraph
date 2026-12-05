// The in-browser pipeline: source files -> tree-sitter (WASM) -> FlagGraph -> Relate (WASM) -> Cypher analysis.
// Every stage is timed so the app can show where the work happened.

import { flagOverview, staleReport } from "./analysis.js";
import { countAccessors, detectSdks, parseToml, PROVIDERS, suggestAccessors } from "./detect.js";
import { DEFAULT_ACCESSORS, Indexer, loadFlags } from "./indexer.js";
import { loadParsers, loadRelate } from "./load.js";
import { GraphStore } from "./store.js";

const tick = () => new Promise((r) => setTimeout(r, 0)); // let the progress UI paint

/** Inspect fetched sources before indexing: SDKs, accessors, repo config, flag-state candidates. */
export function inspectSources(files, extras) {
  const toml = parseToml(extras[".flaggraph.toml"] || "");
  const sdks = detectSdks(files, extras);
  const known = new Set(DEFAULT_ACCESSORS);
  const fromToml = toml.accessors || [];
  const suggestions = suggestAccessors(files, known).filter((s) => !fromToml.includes(s.name));
  const counts = countAccessors(files, [...DEFAULT_ACCESSORS, ...fromToml]);
  return { toml, sdks, suggestions, counts, repoFlags: extras[toml.flags || "flags.json"] || null };
}

/**
 * @param files [{path, text}]  @param options {flagsData|null, accessors, codeowners, onProgress}
 * @returns {store, flags, stale, timings, counts, warnings}
 */
export async function analyse(files, { flagsData = null, accessors = DEFAULT_ACCESSORS, codeowners = "", staleDays = 30, onProgress = () => {}, report = true }) {
  const timings = {};
  const lap = (k, t0) => { timings[k] = performance.now() - t0; };

  let t = performance.now();
  onProgress({ stage: "engines", message: "Loading tree-sitter and Relate (WebAssembly)" });
  await tick();
  const [parsers, RelateDb] = await Promise.all([loadParsers(), loadRelate()]);
  lap("engines", t);

  t = performance.now();
  onProgress({ stage: "parse", message: `Parsing ${files.length.toLocaleString()} files with tree-sitter` });
  await tick();
  const flags = flagsData ? loadFlags(flagsData, { staleDays }) : new Map();
  const graph = new Indexer(files, flags, parsers, { accessors, codeowners, codeOnly: !flagsData }).run();
  lap("parse", t);

  t = performance.now();
  const nodeCount = Object.values(graph.nodes).reduce((a, r) => a + r.length, 0);
  const relCount = Object.values(graph.rels).reduce((a, r) => a + r.length, 0);
  onProgress({ stage: "write", message: `Writing ${nodeCount.toLocaleString()} nodes and ${relCount.toLocaleString()} relationships into Relate` });
  await tick();
  const store = new GraphStore(RelateDb);
  store.write(graph);
  lap("write", t);

  t = performance.now();
  onProgress({ stage: "analyse", message: "Following every flag's value with Cypher" });
  await tick();
  const overview = flagOverview(store.q);
  const stale = report ? staleReport(store.q) : [];
  lap("analyse", t);

  return { store, flags: overview, stale, timings, counts: { nodes: nodeCount, rels: relCount }, warnings: graph.warnings };
}

export { PROVIDERS };
