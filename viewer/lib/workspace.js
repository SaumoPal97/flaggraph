// Workspaces: a prebuilt snapshot (graph exported by the CLI) or a repository analysed in this tab.
import { flagOverview, staleReport } from "../engine/analysis.js";
import { loadRelate, VERSIONS } from "../engine/load.js";
import { parseRepo } from "../engine/github.js";
import { GraphStore } from "../engine/store.js";
import { S } from "./state.js";
import { $, num } from "./ui.js";

export const EXAMPLES = {
  "acme-shop": {
    label: "acme-shop (demo)", file: "data/acme-shop.json",
    gh: { owner: "SaumoPal97", repo: "flaggraph", sha: "main", prefix: "examples/acme-shop/" },
    note: null,
  },
  grafana: {
    label: "Grafana frontend (real flag state)", file: "data/grafana.json",
    gh: { owner: "grafana", repo: "grafana", sha: "d28dadec16db3223ea21912dd65f43d297653d5d", prefix: "" },
    note: 'A snapshot of <a href="https://github.com/grafana/grafana" target="_blank" rel="noopener">Grafana</a>\'s frontend (9,779 files) with Grafana\'s own published toggle registry: GA toggles on by default and toggles Grafana has marked for deletion. Plans were computed by the CLI on the full graph; this page holds the part around the flags. <a href="https://github.com/SaumoPal97/flaggraph/tree/main/examples/grafana" target="_blank" rel="noopener">Method and checks</a>.',
  },
  unleash: {
    label: "Unleash frontend (what-if)", file: "data/unleash.json",
    gh: { owner: "Unleash", repo: "unleash", sha: "ece8b087d1109ed607ba8ef0e9290e73543db06f", prefix: "" },
    note: 'A snapshot of <a href="https://github.com/Unleash/unleash" target="_blank" rel="noopener">Unleash</a>\'s frontend (4,877 files). Each flag is assumed retired at its open-source default; plans are computed live in this tab. <a href="https://github.com/SaumoPal97/flaggraph/tree/main/examples/unleash" target="_blank" rel="noopener">How it was built</a>.',
  },
};

export function setEngine(state, text) {
  const el = $("#engine");
  el.className = `engine ${state}`;
  $("#engine-text").textContent = text;
}

export function refreshEngine() {
  if (!S.store) return;
  const c = S.store.counts();
  setEngine("ready", `Relate ${VERSIONS.relate} · WASM · ${num(c.nodes)} nodes · ${num(S.store.log.length)} queries`);
}

export function refreshWorkspaceSelect() {
  const sel = $("#dataset");
  const live = S.ws && !EXAMPLES[S.ws.id] ? `<option value="${S.ws.id}">${S.ws.label}</option>` : "";
  sel.innerHTML = `<optgroup label="Examples">${Object.entries(EXAMPLES).map(([id, e]) => `<option value="${id}">${e.label}</option>`).join("")}</optgroup>`
    + (live ? `<optgroup label="Analysed in this tab">${live}</optgroup>` : "")
    + `<option value="__new">＋ Analyze a repository…</option>`;
  if (S.ws) sel.value = S.ws.id;
}

export async function loadExample(id) {
  const ex = EXAMPLES[id] || EXAMPLES["acme-shop"];
  setEngine("busy", "Loading Relate (WebAssembly)…");
  const [RelateDb, data] = await Promise.all([loadRelate(), fetch(ex.file).then((r) => r.json())]);
  setEngine("busy", "Writing the graph into Relate…");
  const store = new GraphStore(RelateDb);
  const write = store.load(data);
  const t0 = performance.now();
  S.store = store;
  S.flags = data.flags || flagOverview(store.q);
  S.stale = data.stale || staleReport(store.q);
  S.plans = new Map();
  S.exportedPlans = data.scope === "relevant" ? data.plans || null : null;
  S.ws = {
    id: EXAMPLES[id] ? id : "acme-shop", kind: "example", label: ex.label, note: ex.note, gh: ex.gh, generated_at: data.generated_at, scope: data.scope,
    totals: data.totals, flagSource: data.flags?.some((f) => f.status !== "unknown") ? "export" : "code-only",
    timings: { write, analyse: performance.now() - t0 },
  };
  localStorage.setItem("flaggraph.ws", S.ws.id);
  refreshWorkspaceSelect();
  refreshEngine();
}

/** Make a finished in-browser analysis the current workspace. */
export function activateAnalysis(session, result) {
  const src = session.source;
  S.store = result.store;
  S.flags = result.flags;
  S.stale = result.stale;
  S.plans = new Map();
  S.exportedPlans = null;
  const totals = {
    files: session.files.length,
    functions: result.store.q("MATCH (f:Function) WHERE NOT f.is_module RETURN count(f) AS n")[0].n,
    relationships: result.counts.rels,
  };
  S.ws = {
    id: `live:${src.label}`, kind: src.kind, label: src.label, generated_at: new Date().toISOString().slice(0, 10),
    totals, flagSource: session.flagSource === "code-only" ? "code-only" : "export",
    timings: { ...session.timings, ...result.timings }, source: src, gh: githubOf(src),
    note: src.kind === "github"
      ? `Analysed live from <a href="${src.url}" target="_blank" rel="noopener">${src.label}</a>${src.sha ? ` at <code>${src.sha.slice(0, 7)}</code>` : ""}${src.skipped ? ` (first ${num(session.files.length)} of ${num(src.total)} files)` : ""}, entirely in this tab.`
      : `Analysed from a local folder in this tab. No file left your machine.`,
  };
  refreshWorkspaceSelect();
  refreshEngine();
}

/** owner/repo/commit/subfolder of a GitHub analysis, for "Open on GitHub" links and source snippets. */
function githubOf(src) {
  if (src.kind !== "github") return null;
  const r = parseRepo(src.share);
  if (!r) return null;
  return { owner: r.owner, repo: r.repo, sha: src.sha || src.ref || "HEAD", prefix: r.path ? `${r.path}/` : "" };
}
