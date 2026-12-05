// "Under the hood": what Relate does in FlagGraph, with live numbers from this tab.
import { VERSIONS } from "../engine/load.js";
import { S } from "./state.js";
import { $, $$, esc, ms, num } from "./ui.js";

const FEATURES = [
  ["Embedded, no server", "The same engine runs as a Python library (CLI, MCP server) and as WebAssembly (this page)."],
  ["Single-file store", "The CLI keeps one repository's graph in .flaggraph/graph.rl."],
  ["Variable-length paths", "(:Flag)-[:FLOWS_TO*0..12]->(x) follows a value through fields and parameters."],
  ["List predicates", "all(x IN calls WHERE …) / any(a IN x.arms WHERE …) find functions that lose their last caller."],
  ["Batch writes", "UNWIND $rows … CREATE writes thousands of nodes per statement."],
  ["Multi-type patterns", "[:CALLS|REFERENCES] treats calls and JSX/identifier references alike."],
  ["MCP", "Any MCP-capable coding agent queries the same graph through FlagGraph's tools."],
];

export function renderRelate() {
  const c = S.store.counts();
  const log = S.store.log;
  const t = S.ws.timings || {};
  const engineMs = log.reduce((a, l) => a + (l.engineMs || 0), 0);
  const stages = [
    ["Source", t.fetch, S.ws.kind === "example" ? "prebuilt snapshot" : S.ws.kind === "folder" ? "local folder" : "GitHub"],
    ["tree-sitter", t.parse, "parse + index (WASM)"],
    ["Relate", t.write, "build the graph (WASM)"],
    ["Cypher", S.ws.kind === "example" ? null : t.analyse, S.ws.kind === "example" ? "ranking precomputed by the CLI; plans run here on demand" : "plan every flag (Relate)"],
  ];
  $("#view").innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Under the hood</h1>
      <p>Every number, plan and diagram on this site comes from Cypher queries that <a href="https://github.com/relatedb/relate" target="_blank" rel="noopener">Relate</a>, compiled to WebAssembly, runs inside this tab.</p></div></div>
    <section class="card relate-hero">
      <div class="relate-hero-main"><span class="relate-mark big">R</span><div>
        <div class="muted small">Graph engine</div><div class="hero-title">Relate ${VERSIONS.relate} · WebAssembly · in-memory</div>
        <div class="muted small">${esc(S.ws.label)}</div></div></div>
      <div class="hero-stats">
        <div><b>${num(c.nodes)}</b><span>nodes</span></div><div><b>${num(c.rels)}</b><span>relationships</span></div>
        <div><b>${num(log.length)}</b><span>Cypher queries run</span></div><div><b>${ms(engineMs)}</b><span>inside the engine</span></div>
      </div>
    </section>
    <section class="card" style="margin-top:16px"><div class="card-head"><h2>Pipeline for this workspace</h2><span class="sub">measured in this tab</span></div>
      <div class="pipeline">${stages.map(([name, v, sub], i) => `<div class="pstage ${name === "Relate" || name === "Cypher" ? "relate" : ""}"><b>${name}</b><span>${esc(sub)}</span><em>${v == null ? "–" : ms(v)}</em></div>${i < stages.length - 1 ? '<div class="parrow">→</div>' : ""}`).join("")}</div>
    </section>
    <div class="grid three" style="margin-top:16px">
      ${surface("In your browser", "@relate/relate-wasm", "This page: build the graph, plan flags, run your Cypher. Nothing leaves the tab.")}
      ${surface("On your machine", "relate-db (Python)", "The flaggraph CLI writes .flaggraph/graph.rl and runs the same plans, plus verify.")}
      ${surface("In your agent", "MCP over the embedded store", "Cursor, Copilot, Codex, Claude Code or any MCP client calls stale_flags, cleanup_plan, verify_cleanup and graph_query.")}
    </div>
    <section class="card" style="margin-top:16px"><div class="card-head"><h2>Relate features FlagGraph relies on</h2></div>
      <div class="feature-list">${FEATURES.map(([a, b]) => `<div><b>${esc(a)}</b><span>${esc(b)}</span></div>`).join("")}</div></section>
    <section class="card" style="margin-top:16px"><div class="card-head"><h2>Query log</h2><span class="sub">the last ${Math.min(150, log.length)} of ${num(log.length)} statements Relate executed</span>
      <input type="search" id="logq" class="right" placeholder="Filter"></div>
      <div class="table-wrap" style="max-height:440px;overflow:auto"><table><thead><tr><th>Cypher</th><th class="num">Rows</th><th class="num">Engine</th><th></th></tr></thead>
      <tbody id="logrows"></tbody></table></div></section>
  </div>`;
  const draw = () => {
    const term = ($("#logq").value || "").toLowerCase();
    const rows = log.slice(-150).reverse().filter((l) => l.cypher.toLowerCase().includes(term));
    $("#logrows").innerHTML = rows.map((l, i) => `<tr><td class="mono cy">${esc(l.cypher.length > 220 ? `${l.cypher.slice(0, 220)}…` : l.cypher)}</td>
      <td class="num">${num(l.rows)}</td><td class="num">${l.engineMs != null ? `${l.engineMs.toFixed(2)} ms` : ms(l.ms)}</td>
      <td><a href="#/query" data-i="${i}" class="small">open</a></td></tr>`).join("");
    for (const a of $$("#logrows a[data-i]")) a.onclick = () => { sessionStorage.setItem("fg.query", rows[a.dataset.i].cypher); };
  };
  $("#logq").oninput = draw;
  draw();
}

const surface = (title, pkg, text) => `<section class="card surface"><div class="card-body"><div class="muted small">${title}</div><div class="mono pkg">${pkg}</div><p>${text}</p></div></section>`;
