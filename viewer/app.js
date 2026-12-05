// FlagGraph viewer: loads the exported graph into Relate's WebAssembly build and
// draws each flag's value flow with Cypher queries that run in this browser tab.
import init, { RelateDb } from "https://cdn.jsdelivr.net/npm/@relate/relate-wasm@1.5.0/relate.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

let db, data, current;

function q(cypher, params) {
  const env = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null));
  if (env.error) throw new Error(typeof env.error === "string" ? env.error : JSON.stringify(env.error));
  return env.rows || [];
}

async function load() {
  data = await (await fetch("data.json")).json();
  await init();
  db = new RelateDb();
  const t0 = performance.now();
  const byLabel = {};
  for (const n of data.nodes) (byLabel[n.label] ||= []).push(n.props);
  for (const [label, rows] of Object.entries(byLabel)) q(`UNWIND $rows AS r CREATE (n:Entity:${label}) SET n = r`, { rows });
  const byType = {};
  for (const l of data.links) (byType[l.type] ||= []).push({ s: l.source, t: l.target, p: l.props || {} });
  for (const [type, rows] of Object.entries(byType))
    q(`UNWIND $rows AS r MATCH (a:Entity {id: r.s}), (b:Entity {id: r.t}) CREATE (a)-[x:${type}]->(b) SET x = r.p`, { rows });
  const [c] = q("MATCH (n) WITH count(n) AS nodes MATCH ()-[r]->() RETURN nodes, count(r) AS rels");
  $("engine").textContent = `Relate WASM: ${c.nodes} nodes, ${c.rels} relationships loaded in ${Math.round(performance.now() - t0)} ms`;
  $("engine").className = "ok";
  renderFlagList();
  const first = data.stale.find((s) => s.key === "new-checkout-pipeline") || data.stale[0];
  select(first ? first.key : data.flags[0].key);
  setupConsole();
}

function renderFlagList() {
  const order = { stale: 0, missing: 1, recent: 2, active: 3 };
  const stale = Object.fromEntries(data.stale.map((s) => [s.key, s]));
  const flags = [...data.flags].sort((a, b) => (order[a.status] - order[b.status]) || ((stale[b.key]?.dead_lines || 0) - (stale[a.key]?.dead_lines || 0)));
  $("flags").innerHTML = flags.map((f) => {
    const s = stale[f.key];
    const meta = s ? `always ${String(f.value).toLowerCase()} · ${s.dead_lines} dead lines · ${f.reads} reads` : `${f.reads} reads · ${f.rollout ?? "?"}% rollout`;
    return `<button class="flag" data-k="${esc(f.key)}"><span class="pill ${f.status}">${f.status}</span><span class="k">${esc(f.key)}</span><div class="m">${esc(meta)}</div></button>`;
  }).join("");
  for (const b of document.querySelectorAll(".flag")) b.onclick = () => select(b.dataset.k);
}

function select(key) {
  current = key;
  for (const b of document.querySelectorAll(".flag")) b.classList.toggle("sel", b.dataset.k === key);
  const p = data.plans[key];
  $("fname").textContent = key;
  $("fstatus").innerHTML = `<span class="pill ${p.status}">${p.status}</span>`;
  $("verdict").textContent = p.verdict;
  const stats = [
    ["always serves", p.value === null || p.value === undefined ? "varies" : String(p.value).toLowerCase()],
    ["unchanged for", p.days_unchanged != null ? `${p.days_unchanged} days` : (p.in_service === false ? "not in service" : "n/a")],
    ["dead lines removed", p.dead_lines ?? 0],
    ["files touched", (p.files || []).length],
    ["owners", (p.owners || []).join(", ") || "none"],
  ];
  $("stats").innerHTML = stats.map(([k, v]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");
  $("steps").innerHTML = (p.steps || []).map((s) =>
    `<li><span class="kind">${esc(s.kind)}</span>${md(s.text)}${s.file ? `<span class="loc">${esc(s.file)}:${esc(s.line ?? "")}</span>` : ""}</li>`).join("")
    || "<li>Nothing to do.</li>";
  drawDiagram(key, p);
}

function drawDiagram(key, p) {
  const fid = `flag:${key}`;
  const nodes = new Map();
  const edges = [];
  const add = (id, kind, name, col, extra = {}) => { if (!nodes.has(id)) nodes.set(id, { id, kind, name, col, ...extra }); return nodes.get(id); };

  // Everything below is a live Cypher query against the in-browser Relate database.
  add(fid, "Flag", key, 1, { cls: p.status });
  for (const r of q("MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn.id AS id, fn.name AS name, r.line AS line", { id: fid })) {
    add(r.id, "Function", r.name, 0, { sub: `reads it, line ${r.line}` });
    edges.push({ s: r.id, t: fid, label: "READS_FLAG" });
  }
  const flowIds = q("MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x) RETURN DISTINCT x.id AS id", { id: fid }).map((r) => r.id);
  const flows = q("MATCH (a)-[r:FLOWS_TO]->(b) WHERE a.id IN $ids RETURN a.id AS s, b.id AS t, r.neg AS neg, labels(b) AS lb, b.name AS name, b.fn AS fn",
    { ids: flowIds });
  const depth = { [fid]: 0 };
  for (let changed = true; changed;) {
    changed = false;
    for (const f of flows) if (depth[f.s] !== undefined && (depth[f.t] === undefined || depth[f.t] < depth[f.s] + 1)) { depth[f.t] = depth[f.s] + 1; changed = true; }
  }
  const blocked = new Set((p.blockers || []).map((b) => b.param));
  for (const f of flows) {
    const kind = f.lb.includes("ConfigField") ? "ConfigField" : "Param";
    const sub = kind === "Param" ? `parameter of ${String(f.fn).split("::").pop()}` : "config field";
    add(f.t, kind, f.name, 1 + depth[f.t], { sub, cls: blocked.has(f.t) ? "blocked" : (p.steps || []).some((s) => s.kind === "remove_param" && s.text.includes(`\`${f.name}\``)) ? "dead" : "" });
    edges.push({ s: f.s, t: f.t, label: f.neg ? "FLOWS_TO (not)" : "FLOWS_TO" });
  }
  // Callers that pass something other than the flag keep a parameter alive: show them.
  for (const pid of blocked) {
    const pn = nodes.get(pid);
    if (!pn) continue;
    const fnId = pid.slice("param:".length).split("#")[0];
    const idx = Number(pid.split("#").pop());
    for (const c of q("MATCH (c:Function)-[k:CALLS]->(:Function {id: $fn}) WHERE NOT c.is_test RETURN c.id AS id, c.name AS name, c.file AS file, k.args AS args",
      { fn: fnId })) {
      const arg = (c.args || [])[idx] || "";
      if (arg.startsWith("field:") || arg.startsWith("flag:") || nodes.has(c.id)) continue;
      add(c.id, "Function", c.name, Math.max(0, pn.col - 1), { sub: `other caller, ${c.file}`, cls: "blocked" });
      edges.push({ s: c.id, t: pid, label: "passes another value" });
    }
  }
  const maxCol = Math.max(1, ...[...nodes.values()].map((n) => n.col));
  const guards = q(`MATCH (a)-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function) WHERE a.id IN $ids
                    RETURN a.id AS s, b.id AS b, b.condition AS cond, b.line AS line, b.file AS file, fn.id AS fn, fn.name AS fname, g.neg AS neg`,
    { ids: flowIds });
  const removed = new Set((p.steps || []).filter((s) => s.kind === "remove_branch" || s.kind === "unwrap_branch").map((s) => `${s.file}:${s.line}`));
  for (const g of guards) {
    add(g.b, "Branch", g.cond, maxCol + 1, { sub: `line ${g.line}`, cls: removed.has(`${g.file}:${g.line}`) ? "decided" : "" });
    add(g.fn, "Function", g.fname, maxCol + 2, { sub: g.file });
    edges.push({ s: g.s, t: g.b, label: g.neg ? "GUARDS (not)" : "GUARDS" }, { s: g.b, t: g.fn, label: "IN" });
  }
  const orphans = p.orphans || [];
  if (orphans.length) {
    const calls = q("MATCH (a:Function)-[:CALLS]->(b:Function) WHERE b.id IN $o RETURN a.id AS s, b.id AS t, b.name AS name, b.loc AS loc", { o: orphans });
    const ocol = {};
    for (let changed = true, guard = 0; changed && guard < 20; guard++) {
      changed = false;
      for (const c of calls) {
        const base = nodes.has(c.s) && !orphans.includes(c.s) ? nodes.get(c.s).col : ocol[c.s];
        if (base !== undefined && (ocol[c.t] === undefined || ocol[c.t] < base + 1)) { ocol[c.t] = base + 1; changed = true; }
      }
    }
    for (const c of calls) {
      if (ocol[c.t] === undefined) continue;
      add(c.t, "Function", c.name, ocol[c.t], { sub: `deleted, ${c.loc} lines`, cls: "dead" });
      if (nodes.has(c.s)) edges.push({ s: c.s, t: c.t, label: "CALLS" });
    }
  }
  render(nodes, edges);
}

function render(nodes, edges) {
  const W = 190, H = 50, GX = 70, GY = 18, PAD = 20;
  const cols = {};
  for (const n of nodes.values()) (cols[n.col] ||= []).push(n);
  const colKeys = Object.keys(cols).map(Number).sort((a, b) => a - b);
  const colX = Object.fromEntries(colKeys.map((c, i) => [c, PAD + i * (W + GX)]));
  let maxRows = 0;
  for (const c of colKeys) { cols[c].forEach((n, i) => { n.x = colX[c]; n.y = PAD + 14 + i * (H + GY); }); maxRows = Math.max(maxRows, cols[c].length); }
  const width = PAD * 2 + colKeys.length * (W + GX) - GX, height = PAD * 2 + 14 + maxRows * (H + GY);
  const color = (n) => n.cls === "dead" ? "var(--dead)" : n.cls === "blocked" ? "var(--recent)" : n.kind === "Flag" ? `var(--${n.cls || "stale"})`
    : n.kind === "Branch" ? (n.cls === "decided" ? "var(--dead)" : "#6b7385") : n.kind === "Function" ? "#9aa3b8" : "var(--blue)";
  let svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui" font-size="12">
    <defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#59627a"/></marker></defs>`;
  for (const e of edges) {
    const a = nodes.get(e.s), b = nodes.get(e.t);
    if (!a || !b) continue;
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
    svg += `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}" fill="none" stroke="#59627a" stroke-width="1.4" marker-end="url(#ar)"/>
            <text x="${mx}" y="${(y1 + y2) / 2 - 4}" text-anchor="middle" fill="#7d869c" font-size="10">${esc(e.label)}</text>`;
  }
  for (const n of nodes.values()) {
    const c = color(n), name = n.name.length > 26 ? n.name.slice(0, 25) + "…" : n.name;
    const dash = n.cls === "dead" || n.cls === "decided" ? ` stroke-dasharray="5 3"` : "";
    svg += `<g><title>${esc(n.id)}</title><rect x="${n.x}" y="${n.y}" width="${W}" height="${H}" rx="8" fill="#1d212b" stroke="${c}" stroke-width="1.6"${dash}/>
      <text x="${n.x + 10}" y="${n.y + 17}" fill="${c}" font-size="10" font-family="ui-monospace, Menlo, monospace">${esc(n.kind)}</text>
      <text x="${n.x + 10}" y="${n.y + 32}" fill="#e6e8ee" font-family="ui-monospace, Menlo, monospace">${esc(name)}</text>
      <text x="${n.x + 10}" y="${n.y + 44}" fill="#8b93a7" font-size="10">${esc((n.sub || "").slice(0, 34))}</text></g>`;
  }
  $("diagram").innerHTML = svg + "</svg>";
}

const PRESETS = [
  ["Stale flags and where they are read",
   "MATCH (f:Flag)<-[r:READS_FLAG]-(fn:Function)\nWHERE f.status IN ['stale', 'missing']\nRETURN f.key AS flag, f.served_value AS always, fn.name AS function, fn.file AS file, r.line AS line\nORDER BY flag"],
  ["Follow a flag's value",
   "MATCH p = (f:Flag {key: 'recommendations-v2'})-[:FLOWS_TO*0..10]->(x)-[:GUARDS]->(b:Branch)\nRETURN [n IN nodes(p) | coalesce(n.name, n.key)] AS flow, b.condition AS decides, b.file AS file, b.line AS line"],
  ["Every caller of processOrder",
   "MATCH (c:Function)-[k:CALLS]->(g:Function {name: 'processOrder'})\nRETURN c.name AS caller, c.file AS file, k.line AS line, k.args AS passes"],
  ["Which team owns stale-flag code",
   "MATCH (f:Flag {status: 'stale'})<-[:READS_FLAG]-(fn:Function)<-[:DEFINES]-(:File)-[:OWNED_BY]->(t:Team)\nRETURN t.name AS team, collect(DISTINCT f.key) AS stale_flags"],
  ["Flags in code but missing from the service",
   "MATCH (f:Flag {in_service: false})<-[r:READS_FLAG]-(fn:Function)\nRETURN f.key AS flag, fn.file AS file, r.line AS line"],
  ["Tests that pin a flag",
   "MATCH (t:File)-[m:MENTIONS_FLAG]->(f:Flag)\nRETURN t.path AS test_file, f.key AS flag, f.status AS status, m.line AS line"],
];

function setupConsole() {
  $("presets").innerHTML = PRESETS.map(([name], i) => `<button class="btn" data-i="${i}">${esc(name)}</button>`).join("");
  for (const b of $("presets").querySelectorAll("button")) b.onclick = () => { $("q").value = PRESETS[b.dataset.i][1]; runQuery(); };
  $("run").onclick = runQuery;
  $("q").addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") runQuery(); });
  $("q").value = PRESETS[0][1];
  runQuery();
}

function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return `<code>${esc(JSON.stringify(v))}</code>`;
  return esc(v);
}

function runQuery() {
  $("qerr").textContent = "";
  const t0 = performance.now();
  try {
    const rows = q($("q").value);
    const cols = rows.length ? Object.keys(rows[0]) : [];
    $("qmeta").textContent = `${rows.length} rows in ${(performance.now() - t0).toFixed(1)} ms`;
    $("qout").innerHTML = rows.length
      ? `<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join("")}</tr>`).join("")}</table>`
      : "";
  } catch (e) {
    $("qmeta").textContent = "";
    $("qout").innerHTML = "";
    $("qerr").textContent = e.message;
  }
}

load().catch((e) => { $("engine").textContent = "failed to load: " + e.message; console.error(e); });
