// FlagGraph web app. Loads an exported graph into Relate's WebAssembly build; every view
// below is driven by Cypher queries against that in-browser database.
import init, { RelateDb } from "https://cdn.jsdelivr.net/npm/@relate/relate-wasm@1.5.0/relate.js";

const DATASETS = {
  "acme-shop": { file: "data/acme-shop.json", label: "acme-shop (demo)" },
  unleash: { file: "data/unleash.json", label: "Unleash frontend (what-if)" },
};
const S = { db: null, data: null, ws: null, sort: { key: "dead", dir: -1 }, filter: "all", search: "" };
const $ = (sel, el = document) => el.querySelector(sel);
const view = $("#view");

// ---------------------------------------------------------------- helpers
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
const num = (n) => (n ?? 0).toLocaleString("en-US");
const short = (id) => String(id).split("::").pop();
const STATUS_LABEL = { stale: "Stale", missing: "Missing in service", recent: "Recent", active: "Active", unreferenced: "Unreferenced" };
const badge = (st) => `<span class="badge b-${st}">${STATUS_LABEL[st] || st}</span>`;
const serves = (v) => (v === null || v === undefined ? "varies" : String(v).toLowerCase());

function q(cypher, params) {
  const env = JSON.parse(S.db.execute(cypher, params ? JSON.stringify(params) : null));
  if (env.error) throw new Error(typeof env.error === "string" ? env.error : JSON.stringify(env.error));
  return env.rows || [];
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 1800);
}
async function copy(text, what) {
  await navigator.clipboard.writeText(text);
  toast(`${what} copied`);
}

// display status: a flag nothing in the indexed code reads is "unreferenced"
const statusOf = (f) => (f.reads === 0 && f.in_service !== false ? "unreferenced" : f.status);
const staleBy = () => Object.fromEntries(S.data.stale.map((s) => [s.key, s]));

// ---------------------------------------------------------------- data
async function loadWorkspace(ws) {
  S.ws = DATASETS[ws] ? ws : "acme-shop";
  localStorage.setItem("flaggraph.ws", S.ws);
  $("#dataset").value = S.ws;
  setEngine("busy", "Loading graph…");
  view.innerHTML = `<div class="loading"><div class="spinner"></div>Loading ${esc(DATASETS[S.ws].label)} into Relate…</div>`;
  S.data = await (await fetch(DATASETS[S.ws].file)).json();
  S.db = new RelateDb();
  const t0 = performance.now();
  const byLabel = {};
  for (const n of S.data.nodes) (byLabel[n.label] ||= []).push(n.props);
  for (const [label, rows] of Object.entries(byLabel)) q(`UNWIND $rows AS r CREATE (n:Entity:${label}) SET n = r`, { rows });
  q("CREATE INDEX entity_id IF NOT EXISTS FOR (n:Entity) ON (n.id)");
  const byType = {};
  for (const l of S.data.links) (byType[l.type] ||= []).push({ s: l.source, t: l.target, p: l.props || {} });
  for (const [type, rows] of Object.entries(byType))
    q(`UNWIND $rows AS r MATCH (a:Entity {id: r.s}), (b:Entity {id: r.t}) CREATE (a)-[x:${type}]->(b) SET x = r.p`, { rows });
  const [c] = q("MATCH (n) WITH count(n) AS nodes MATCH ()-[r]->() RETURN nodes, count(r) AS rels");
  S.counts = c;
  setEngine("ready", `Relate WASM · ${num(c.nodes)} nodes · ${Math.round(performance.now() - t0)} ms`);
}

function setEngine(state, text) {
  $("#engine").className = `engine ${state}`;
  $("#engine-text").textContent = text;
}

// ---------------------------------------------------------------- router
function route() {
  const [, page = "overview", arg, tab] = location.hash.split("/");
  for (const a of document.querySelectorAll("[data-nav]"))
    a.classList.toggle("active", a.dataset.nav === (page === "flag" ? "flags" : page));
  try {
    if (page === "flags") renderFlags();
    else if (page === "flag" && arg) renderFlag(decodeURIComponent(arg), tab || "plan");
    else if (page === "query") renderQuery();
    else renderOverview();
  } catch (e) {
    view.innerHTML = `<div class="page"><div class="card"><div class="err">${esc(e.message)}</div></div></div>`;
    console.error(e);
  }
  view.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- overview
function renderOverview() {
  const d = S.data;
  const flags = d.flags.map((f) => ({ ...f, st: statusOf(f) }));
  const inCode = d.stale.filter((s) => s.files > 0);
  const deadTotal = inCode.reduce((a, s) => a + s.dead_lines, 0);
  const teams = new Set(inCode.flatMap((s) => s.owners));
  const count = (st) => flags.filter((f) => f.st === st).length;
  const top = [...inCode].sort((a, b) => b.dead_lines - a.dead_lines).slice(0, 8);
  const max = Math.max(1, ...top.map((t) => t.dead_lines));
  const order = ["stale", "missing", "unreferenced", "recent", "active"];
  const colors = { stale: "var(--stale)", missing: "var(--missing)", unreferenced: "#9aa1ad", recent: "#d9b200", active: "#1aa260" };
  const scopeNote = d.scope === "relevant"
    ? `<div class="notice"><span>ⓘ</span><span>${esc(d.repo)}: the full graph has ${num(d.totals.files)} files and ${num(d.totals.functions)} functions; this page holds the part around its flags (${num(S.counts.nodes)} nodes). This workspace is a what-if run: each flag is assumed retired at its open-source default. <a href="https://github.com/SaumoPal97/flaggraph/tree/main/examples/unleash" target="_blank" rel="noopener">How it was built</a>.</span></div>`
    : "";

  view.innerHTML = `<div class="page">
    <div class="page-head"><div>
      <h1>Overview</h1>
      <p>${esc(d.repo)} · indexed ${esc(d.generated_at)} · ${num(d.totals?.files)} files, ${num(d.totals?.functions)} functions</p>
    </div><div class="actions"><a class="btn primary" href="#/flags">Review flags</a></div></div>
    ${scopeNote}
    <div class="grid kpis">
      ${kpi("Stale flags in code", count("stale"), "serve one value, unchanged 30+ days")}
      ${kpi("Dead code removable", `${num(deadTotal)} lines`, `across ${inCode.length} flag cleanups`)}
      ${kpi("Missing from flag service", count("missing"), "read in code, unknown to the service")}
      ${kpi("Teams to involve", teams.size || "–", teams.size ? "from CODEOWNERS" : "no CODEOWNERS found")}
    </div>
    <div class="grid two">
      <section class="card">
        <div class="card-head"><h2>Top cleanup opportunities</h2><span class="sub">ranked by dead code removed</span>
          <a class="right" href="#/flags">All flags →</a></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Flag</th><th>Always</th><th class="num">Unchanged</th><th class="num">Dead lines</th><th class="num">Files</th><th>Owners</th></tr></thead>
          <tbody>${top.map((s) => `<tr class="click" data-flag="${esc(s.key)}">
            <td><span class="key">${esc(s.key)}</span>${s.blocked ? ` <span class="tag">partial</span>` : ""}</td>
            <td><span class="chip">${serves(s.value)}</span></td>
            <td class="num">${s.status === "missing" ? "–" : `${s.days_unchanged}d`}</td>
            <td class="num"><div class="bar-cell">${num(s.dead_lines)}<div class="bar-track"><div class="bar" style="width:${(100 * s.dead_lines) / max}%"></div></div></div></td>
            <td class="num">${s.files}</td>
            <td class="muted">${esc(s.owners.join(", ") || "–")}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No stale flags.</td></tr>`}</tbody>
        </table></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>Flag health</h2><span class="sub">${flags.length} flags</span></div>
        <div class="card-body">
          <div class="stack">${order.map((st) => `<span style="width:${(100 * count(st)) / Math.max(1, flags.length)}%;background:${colors[st]}"></span>`).join("")}</div>
          <div class="legend">${order.map((st) => `<div><span class="sw" style="background:${colors[st]}"></span>${STATUS_LABEL[st]}<b>${count(st)}</b></div>`).join("")}</div>
        </div>
        <div class="card-head" style="border-top:1px solid var(--border)"><h2>How it works</h2></div>
        <div class="card-body" style="font-size:13px;color:var(--text-2);display:grid;gap:8px">
          <div><b style="color:var(--text)">1. Index</b> code + flag-service export into a Relate graph.</div>
          <div><b style="color:var(--text)">2. Plan</b> follow each flag's value to what dies.</div>
          <div><b style="color:var(--text)">3. Clean up</b> by hand or with Claude Code over MCP.</div>
          <div><b style="color:var(--text)">4. Verify</b> the diff against the graph, no LLM needed.</div>
        </div>
      </section>
    </div></div>`;
  bindRowClicks();
}

const kpi = (label, value, hint) =>
  `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="hint">${esc(hint)}</div></div>`;

function bindRowClicks() {
  for (const tr of view.querySelectorAll("tr[data-flag]"))
    tr.onclick = () => (location.hash = `#/flag/${encodeURIComponent(tr.dataset.flag)}`);
}

// ---------------------------------------------------------------- flags table
function renderFlags() {
  const stale = staleBy();
  const rows = S.data.flags.map((f) => ({
    ...f, st: statusOf(f), dead: stale[f.key]?.files ? stale[f.key].dead_lines : null, owners: stale[f.key]?.owners || [],
  }));
  const filters = ["all", "stale", "missing", "unreferenced", "recent", "active"];
  const cols = [
    ["key", "Flag"], ["st", "Status"], ["value", "Serves"], ["rollout", "Rollout", "num"],
    ["days_unchanged", "Unchanged", "num"], ["reads", "Code reads", "num"], ["dead", "Dead lines", "num"], ["owners", "Owners"],
  ];
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Flags</h1><p>Every flag in the flag service or read in code, with what removing it would delete.</p></div></div>
    <section class="card">
      <div class="toolbar">
        <input type="search" id="search" placeholder="Search flags" value="${esc(S.search)}">
        <div class="seg" id="filters">${filters.map((f) => `<button data-f="${f}" class="${S.filter === f ? "on" : ""}">${f === "all" ? "All" : STATUS_LABEL[f]}</button>`).join("")}</div>
        <span class="muted" id="count" style="margin-left:auto"></span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr>${cols.map(([k, label, cls]) => `<th class="sortable ${cls || ""}" data-k="${k}">${label}<span class="arrow">${S.sort.key === k ? (S.sort.dir < 0 ? "↓" : "↑") : ""}</span></th>`).join("")}</tr></thead>
        <tbody id="rows"></tbody>
      </table></div>
    </section></div>`;

  const draw = () => {
    const term = S.search.toLowerCase();
    const list = rows
      .filter((r) => (S.filter === "all" || r.st === S.filter) && r.key.toLowerCase().includes(term))
      .sort((a, b) => {
        const va = a[S.sort.key] ?? -1, vb = b[S.sort.key] ?? -1;
        return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * S.sort.dir || a.key.localeCompare(b.key);
      });
    $("#count").textContent = `${list.length} of ${rows.length}`;
    $("#rows").innerHTML = list.map((r) => `<tr class="click" data-flag="${esc(r.key)}">
      <td><span class="key">${esc(r.key)}</span></td><td>${badge(r.st)}</td>
      <td><span class="chip">${serves(r.value)}</span></td>
      <td class="num">${r.rollout == null ? "–" : `${r.rollout}%`}</td>
      <td class="num">${r.days_unchanged == null ? "–" : `${r.days_unchanged}d`}</td>
      <td class="num">${r.reads}</td><td class="num">${r.dead == null ? "–" : num(r.dead)}</td>
      <td class="muted">${esc(r.owners.join(", ") || "–")}</td></tr>`).join("") || `<tr><td colspan="8" class="empty">No flags match.</td></tr>`;
    bindRowClicks();
  };
  $("#search").oninput = (e) => { S.search = e.target.value; draw(); };
  for (const b of view.querySelectorAll("#filters button")) b.onclick = () => { S.filter = b.dataset.f; renderFlags(); };
  for (const th of view.querySelectorAll("th.sortable"))
    th.onclick = () => {
      S.sort = { key: th.dataset.k, dir: S.sort.key === th.dataset.k ? -S.sort.dir : th.dataset.k === "key" ? 1 : -1 };
      renderFlags();
    };
  draw();
}

// ---------------------------------------------------------------- flag detail
const KIND = {
  inline_flag: ["Inline flag", ""], inline_argument: ["Inline argument", ""], remove_branch: ["Remove branch", "danger"],
  unwrap_branch: ["Unwrap", ""], simplify_condition: ["Simplify", ""], remove_param: ["Remove param", "danger"],
  remove_field: ["Remove field", "danger"], keep_field: ["Keep field", ""], delete_function: ["Delete function", "danger"],
  update_test: ["Update test", ""], delete_flag: ["Flag service", "info"], note: ["Note", "info"],
};

function renderFlag(key, tab) {
  const f = S.data.flags.find((x) => x.key === key);
  const p = S.data.plans[key];
  if (!f || !p) { view.innerHTML = `<div class="page"><div class="card empty">Unknown flag ${esc(key)}.</div></div>`; return; }
  const st = statusOf(f);
  const steps = p.steps || [];
  const deleted = steps.filter((s) => s.kind === "delete_function");
  const prompt = `Use the flag-cleanup skill to remove the feature flag \`${key}\`. Follow FlagGraph's cleanup plan exactly and call verify_cleanup until it passes.`;
  const planMd = `## Remove \`${key}\` (always ${serves(p.value)})\n\n${steps.map((s, i) => `${i + 1}. ${s.text}${s.file ? ` (${s.file}:${s.line ?? ""})` : ""}`).join("\n")}\n`;
  const tabs = [["plan", "Plan", steps.length], ["flow", "Value flow"], ["code", "Affected code", (p.files || []).length]];

  view.innerHTML = `<div class="page">
    <div class="crumbs"><a href="#/flags">Flags</a> / ${esc(key)}</div>
    <div class="page-head"><div>
      <h1 class="mono" style="font-size:20px">${esc(key)}</h1>
      <p>${badge(st)} <span style="margin-left:8px">${esc(p.description || "")}</span></p>
    </div><div class="actions">
      <button class="btn" id="copy-plan"><svg viewBox="0 0 16 16"><rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 009.5 2h-6A1.5 1.5 0 002 3.5v6A1.5 1.5 0 003.5 11H5"/></svg>Copy plan</button>
      ${steps.length ? `<button class="btn primary" id="copy-prompt"><svg viewBox="0 0 16 16"><path d="M5 4L1 8l4 4M11 4l4 4-4 4"/></svg>Copy Claude Code prompt</button>` : ""}
    </div></div>
    ${p.verdict !== "clean up" ? `<div class="notice ${st === "active" || st === "recent" ? "warn" : ""}"><span>ⓘ</span><span>${esc(p.verdict)}.</span></div>` : ""}
    ${(p.blockers || []).length ? `<div class="notice warn"><span>⚠</span><span>Partial cleanup: ${p.blockers.map((b) => {
      const pname = q("MATCH (x:Param {id: $id}) RETURN x.name AS n", { id: b.param })[0]?.n || "?";
      return `parameter <code>${esc(pname)}</code> of <code>${esc(short(b.param.slice(6).replace(/#\d+$/, "")))}</code> stays because other callers pass ${md(b.other_sources.join(", "))}`;
    }).join("; ")}.</span></div>` : ""}
    <section class="card"><div class="stats">
      ${stat("Always serves", serves(p.value))}
      ${stat("Unchanged for", p.days_unchanged != null ? `${p.days_unchanged} days` : p.in_service === false ? "not in service" : "–")}
      ${stat("Dead lines removed", num(p.dead_lines || 0))}
      ${stat("Files touched", (p.files || []).length)}
      ${stat("Owners", (p.owners || []).join(", ") || "–")}
    </div></section>
    <div class="tabs">${tabs.map(([id, label, n]) => `<button data-tab="${id}" class="${tab === id ? "on" : ""}">${label}${n != null ? `<span class="count">${n}</span>` : ""}</button>`).join("")}</div>
    <div id="tab"></div></div>`;

  for (const b of view.querySelectorAll(".tabs button")) b.onclick = () => (location.hash = `#/flag/${encodeURIComponent(key)}/${b.dataset.tab}`);
  $("#copy-plan").onclick = () => copy(planMd, "Plan");
  if ($("#copy-prompt")) $("#copy-prompt").onclick = () => copy(prompt, "Claude Code prompt");

  const el = $("#tab");
  if (tab === "flow") {
    el.innerHTML = `<section class="card"><div class="card-head"><h2>Where the value goes</h2><span class="sub">every box is a node in the Relate graph, drawn from live Cypher</span></div>
      <div class="diagram" id="diagram"></div>
      <div class="legend-row"><span><span class="sw" style="background:var(--primary)"></span>Flag</span><span><span class="sw" style="background:#0f8b8d"></span>Config field</span>
        <span><span class="sw" style="background:#7a4fd6"></span>Parameter</span><span><span class="sw" style="background:#8b93a3"></span>Branch / function</span>
        <span><span class="sw" style="background:var(--danger)"></span>Deleted by the cleanup</span><span><span class="sw" style="background:#d9a400"></span>Kept: another caller passes a different value</span></div>
      <details class="cypher"><summary>Cypher behind this view</summary><pre>${esc(FLOW_QUERIES)}</pre></details></section>`;
    $("#diagram").innerHTML = diagram(key, p);
  } else if (tab === "code") {
    el.innerHTML = affected(p, deleted);
  } else {
    el.innerHTML = `<section class="card"><ol class="steps">${steps.map((s, i) => {
      const [label, cls] = KIND[s.kind] || [s.kind, ""];
      return `<li><span class="n">${i + 1}</span><span><span class="tag ${cls}">${label}</span></span>
        <div><div class="text">${md(s.text)}</div>${s.file ? `<div class="loc"><span class="chip">${esc(s.file)}${s.line ? `:${s.line}` : ""}</span></div>` : ""}</div></li>`;
    }).join("") || `<li style="display:block" class="empty">Nothing to do for this flag.</li>`}</ol></section>`;
  }
}

const stat = (label, value) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div></div>`;

function affected(p, deleted) {
  const owners = Object.fromEntries(
    q("UNWIND $files AS f MATCH (:File {path: f})-[:OWNED_BY]->(t:Team) RETURN f AS file, t.name AS team", { files: p.files || [] })
      .map((r) => [r.file, r.team]),
  );
  const table = (title, head, body, empty) => `<section class="card" style="margin-bottom:16px"><div class="card-head"><h2>${title}</h2></div>
    <div class="table-wrap"><table><thead><tr>${head.map((h) => `<th class="${h[1] || ""}">${h[0]}</th>`).join("")}</tr></thead>
    <tbody>${body || `<tr><td colspan="${head.length}" class="empty">${empty}</td></tr>`}</tbody></table></div></section>`;
  return table("Files touched", [["File"], ["Owner"], ["Steps", "num"]],
    (p.files || []).map((f) => `<tr><td class="mono">${esc(f)}</td><td>${esc(owners[f] || "–")}</td><td class="num">${(p.steps || []).filter((s) => s.file === f).length}</td></tr>`).join(""), "No files.")
    + table("Functions deleted", [["Function"], ["File"], ["Lines", "num"]],
      deleted.map((s) => { const m = s.text.match(/(\d+) lines/); return `<tr><td class="key">${esc(short(s.fn))}</td><td class="mono">${esc(s.file)}:${s.line}</td><td class="num">${m ? m[1] : ""}</td></tr>`; }).join(""),
      "No function loses all its callers.")
    + table("Tests to update", [["Test file"]], (p.tests || []).map((t) => `<tr><td class="mono">${esc(t)}</td></tr>`).join(""), "No tests set this flag.");
}

// ---------------------------------------------------------------- value-flow diagram (live Cypher)
const FLOW_QUERIES = `// who reads the flag
MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn, r.line
// where its value flows: config fields, call arguments, parameters
MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x) RETURN DISTINCT x.id
MATCH (a)-[r:FLOWS_TO]->(b) WHERE a.id IN $ids RETURN a, r.neg, b
// which branches those values decide
MATCH (a)-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function) WHERE a.id IN $ids RETURN a, b, fn
// what loses its last caller
MATCH (a:Function)-[:CALLS|REFERENCES]->(b:Function) WHERE b.id IN $orphans RETURN a, b`;

function diagram(key, p) {
  const fid = `flag:${key}`;
  const nodes = new Map();
  const edges = [];
  const add = (id, kind, name, col, extra = {}) => { if (!nodes.has(id)) nodes.set(id, { id, kind, name, col, ...extra }); return nodes.get(id); };
  add(fid, "Flag", key, 1);
  for (const r of q("MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn.id AS id, fn.name AS name, fn.file AS file, r.line AS line", { id: fid })) {
    add(r.id, "Function", r.name, 0, { sub: `reads it · line ${r.line}` });
    edges.push({ s: r.id, t: fid, label: "READS_FLAG" });
  }
  const ids = q("MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x) RETURN DISTINCT x.id AS id", { id: fid }).map((r) => r.id);
  const flows = q("MATCH (a)-[r:FLOWS_TO]->(b) WHERE a.id IN $ids RETURN a.id AS s, b.id AS t, r.neg AS neg, labels(b) AS lb, b.name AS name, b.fn AS fn", { ids });
  const depth = { [fid]: 0 };
  for (let changed = true, guard = 0; changed && guard < 30; guard++) {
    changed = false;
    for (const f of flows) if (depth[f.s] !== undefined && (depth[f.t] === undefined || depth[f.t] < depth[f.s] + 1)) { depth[f.t] = depth[f.s] + 1; changed = true; }
  }
  const blocked = new Set((p.blockers || []).map((b) => b.param));
  const removedParams = new Set((p.steps || []).filter((s) => s.kind === "remove_param").map((s) => s.text.split("`")[1]));
  for (const f of flows) {
    const kind = f.lb.includes("ConfigField") ? "ConfigField" : "Param";
    add(f.t, kind, f.name, 1 + (depth[f.t] || 1), {
      sub: kind === "Param" ? `param of ${short(f.fn)}` : "config field",
      cls: blocked.has(f.t) ? "blocked" : kind === "Param" && removedParams.has(f.name) ? "dead" : "",
    });
    edges.push({ s: f.s, t: f.t, label: f.neg ? "FLOWS_TO (not)" : "FLOWS_TO" });
  }
  for (const pid of blocked) {
    const pn = nodes.get(pid);
    if (!pn) continue;
    const idx = Number(pid.split("#").pop());
    for (const c of q("MATCH (c:Function)-[k:CALLS]->(:Function {id: $fn}) WHERE NOT c.is_test RETURN c.id AS id, c.name AS name, c.file AS file, k.args AS args", { fn: pid.slice(6).split("#")[0] })) {
      const arg = (c.args || [])[idx] || "";
      if (arg.startsWith("field:") || arg.startsWith("flag:") || nodes.has(c.id)) continue;
      add(c.id, "Function", c.name, Math.max(0, pn.col - 1), { sub: "other caller", cls: "blocked" });
      edges.push({ s: c.id, t: pid, label: "passes another value" });
    }
  }
  const maxCol = Math.max(1, ...[...nodes.values()].map((n) => n.col));
  const decided = new Set((p.steps || []).filter((s) => ["remove_branch", "unwrap_branch"].includes(s.kind)).map((s) => `${s.file}:${s.line}`));
  const guards = q("MATCH (a)-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function) WHERE a.id IN $ids RETURN a.id AS s, b.id AS b, b.condition AS cond, b.kind AS kind, b.line AS line, b.file AS file, fn.id AS fn, fn.name AS fname, g.neg AS neg", { ids });
  const branchCol = maxCol + 1;
  for (const g of guards) {
    add(g.b, "Branch", g.cond.replace(/\s+/g, " "), branchCol, {
      sub: `${g.kind.replace("_", " ")} in ${g.fname} :${g.line}`,
      cls: decided.has(`${g.file}:${g.line}`) ? "decided" : "",
    });
    edges.push({ s: g.s, t: g.b, label: g.neg ? "GUARDS (not)" : "GUARDS" });
  }
  // functions that lose their last caller, hung off the branch that kills them
  const orphans = p.orphans || [];
  if (orphans.length) {
    const calls = q("MATCH (a:Function)-[k:CALLS|REFERENCES]->(b:Function) WHERE b.id IN $o RETURN a.id AS s, b.id AS t, b.name AS name, b.loc AS loc, k.arms AS arms", { o: orphans });
    const col = {};
    const from = {};
    for (const c of calls) {
      const arm = (c.arms || []).map((a) => a.replace(/:(then|else)$/, "")).find((b) => nodes.has(b));
      if (arm) { col[c.t] = branchCol + 1; from[c.t] ||= arm; }
    }
    for (let changed = true, guard = 0; changed && guard < 30; guard++) {
      changed = false;
      for (const c of calls) {
        if (col[c.s] !== undefined && orphans.includes(c.s) && (col[c.t] === undefined || col[c.t] < col[c.s] + 1) && !from[c.t]) {
          col[c.t] = col[c.s] + 1; changed = true;
        }
      }
    }
    for (const c of calls) {
      if (col[c.t] === undefined) continue;
      add(c.t, "Function", c.name, col[c.t], { sub: `deleted · ${c.loc} lines`, cls: "dead" });
    }
    const seen = new Set();
    for (const [t, b] of Object.entries(from)) { edges.push({ s: b, t, label: "only caller" }); seen.add(t); }
    for (const c of calls) {
      if (!seen.has(`${c.s}>${c.t}`) && orphans.includes(c.s) && nodes.has(c.s) && nodes.has(c.t) && !from[c.t]) {
        edges.push({ s: c.s, t: c.t, label: "CALLS" });
        seen.add(`${c.s}>${c.t}`);
      }
    }
  }
  return svg(nodes, edges);
}

function svg(nodes, edges) {
  const W = 200, H = 54, GX = 64, GY = 16, PAD = 22;
  const cols = {};
  for (const n of nodes.values()) (cols[n.col] ||= []).push(n);
  const keys = Object.keys(cols).map(Number).sort((a, b) => a - b);
  let rowsMax = 0;
  keys.forEach((c, i) => { cols[c].forEach((n, j) => { n.x = PAD + i * (W + GX); n.y = PAD + j * (H + GY); }); rowsMax = Math.max(rowsMax, cols[c].length); });
  const width = PAD * 2 + keys.length * (W + GX) - GX, height = PAD * 2 + rowsMax * (H + GY) - GY;
  const accent = (n) => n.cls === "dead" || n.cls === "decided" ? "#c4314b" : n.cls === "blocked" ? "#d9a400"
    : { Flag: "#215bd6", ConfigField: "#0f8b8d", Param: "#7a4fd6" }[n.kind] || "#8b93a3";
  let out = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, sans-serif" font-size="12">
    <defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#a3aab7"/></marker></defs>`;
  for (const e of edges) {
    const a = nodes.get(e.s), b = nodes.get(e.t);
    if (!a || !b) continue;
    const back = b.x <= a.x;
    const x1 = back ? a.x + W / 2 : a.x + W, y1 = back ? a.y + H : a.y + H / 2, x2 = back ? b.x + W / 2 : b.x, y2 = back ? b.y : b.y + H / 2;
    const mx = (x1 + x2) / 2;
    const d = back ? `M${x1},${y1} C${x1},${y1 + 30} ${x2},${y2 - 30} ${x2},${y2 - 2}` : `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`;
    out += `<path d="${d}" fill="none" stroke="#b7bdc8" stroke-width="1.3" marker-end="url(#ar)"/>`;
    if (!back) out += `<text x="${mx}" y="${(y1 + y2) / 2 - 5}" text-anchor="middle" fill="#8b93a3" font-size="9.5" font-family="ui-monospace, Menlo, monospace">${esc(e.label)}</text>`;
  }
  for (const n of nodes.values()) {
    const c = accent(n), dead = n.cls === "dead" || n.cls === "decided";
    const name = n.name.length > 27 ? `${n.name.slice(0, 26)}…` : n.name;
    out += `<g><title>${esc(n.id)}</title>
      <rect x="${n.x}" y="${n.y}" width="${W}" height="${H}" rx="8" fill="${dead ? "#fff5f6" : "#ffffff"}" stroke="${dead ? c : "#dde1e7"}" ${dead ? 'stroke-dasharray="5 3"' : ""}/>
      <rect x="${n.x}" y="${n.y + 8}" width="3" height="${H - 16}" rx="1.5" fill="${c}"/>
      <text x="${n.x + 14}" y="${n.y + 17}" fill="${c}" font-size="10" font-weight="600" letter-spacing=".04em">${esc(n.kind.toUpperCase())}</text>
      <text x="${n.x + 14}" y="${n.y + 33}" fill="#16191f" font-family="ui-monospace, Menlo, monospace" font-size="12">${esc(name)}</text>
      <text x="${n.x + 14}" y="${n.y + 46}" fill="#6f7787" font-size="10.5">${esc((n.sub || "").slice(0, 34))}</text></g>`;
  }
  return `${out}</svg>`;
}

// ---------------------------------------------------------------- query workbench
function presets() {
  const top = S.data.stale.find((s) => s.files > 0) || S.data.stale[0] || { key: "" };
  const fn = (S.data.plans[top.key]?.functions || [])[0];
  return [
    ["Stale flags and where they are read", "flags × reads",
      "MATCH (f:Flag)<-[r:READS_FLAG]-(fn:Function)\nWHERE f.status IN ['stale', 'missing']\nRETURN f.key AS flag, f.served_value AS always, fn.name AS function, fn.file AS file, r.line AS line\nORDER BY flag LIMIT 100"],
    ["Follow a flag's value", "variable-length path",
      `MATCH p = (f:Flag {key: '${top.key}'})-[:FLOWS_TO*0..10]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function)\nRETURN [n IN nodes(p) | coalesce(n.name, n.key)] AS flow, b.condition AS decides, fn.name AS in_function, b.line AS line`],
    ["Every caller of a function", "blast radius",
      `MATCH (c:Function)-[k:CALLS|REFERENCES]->(g:Function {id: '${fn || ""}'})\nRETURN c.name AS caller, c.file AS file, k.line AS line, k.arms AS inside_branches`],
    ["Branches decided per flag", "aggregation",
      "MATCH (f:Flag)-[:FLOWS_TO*0..8]->(x)-[:GUARDS]->(b:Branch)\nRETURN f.key AS flag, f.status AS status, count(DISTINCT b) AS branches\nORDER BY branches DESC LIMIT 25"],
    ["Flags missing from the service", "zombie flags",
      "MATCH (f:Flag {in_service: false})<-[r:READS_FLAG]-(fn:Function)\nRETURN f.key AS flag, fn.file AS file, r.line AS line ORDER BY flag"],
    ["Tests that set a flag", "test impact",
      "MATCH (t:File)-[m:MENTIONS_FLAG]->(f:Flag)\nRETURN t.path AS test_file, f.key AS flag, f.status AS status, m.line AS line ORDER BY flag"],
    ["Who owns stale-flag code", "CODEOWNERS",
      "MATCH (f:Flag)<-[:READS_FLAG]-(:Function)<-[:DEFINES]-(:File)-[:OWNED_BY]->(t:Team)\nWHERE f.status = 'stale'\nRETURN t.name AS team, collect(DISTINCT f.key) AS stale_flags ORDER BY team"],
  ];
}

function renderQuery() {
  const list = presets();
  const labels = q("MATCH (n) UNWIND [l IN labels(n) WHERE l <> 'Entity'] AS label RETURN label, count(*) AS n ORDER BY n DESC");
  const types = q("MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC");
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Query</h1><p>Cypher against the graph, executed by Relate compiled to WebAssembly in this tab. Nothing leaves your browser.</p></div></div>
    <div class="query-layout">
      <div>
        <section class="card presets"><div class="card-head"><h2>Saved queries</h2></div>
          ${list.map(([name, sub], i) => `<button data-i="${i}">${esc(name)}<span>${esc(sub)}</span></button>`).join("")}</section>
        <section class="card" style="margin-top:16px"><div class="card-head"><h2>Schema</h2></div>
          <div class="schema">${labels.map((l) => `<span class="chip">:${esc(l.label)} ${num(l.n)}</span>`).join("")}</div>
          <div class="schema" style="padding-top:0">${types.map((t) => `<span class="chip">[:${esc(t.type)}] ${num(t.n)}</span>`).join("")}</div></section>
      </div>
      <section class="card">
        <textarea class="editor" id="cypher" spellcheck="false" aria-label="Cypher query"></textarea>
        <div class="run-row"><button class="btn primary" id="run">Run</button><span class="muted">⌘/Ctrl + Enter</span><span class="muted" id="meta" style="margin-left:auto"></span></div>
        <div id="out"></div>
      </section>
    </div></div>`;
  const ed = $("#cypher");
  for (const b of view.querySelectorAll(".presets button[data-i]")) b.onclick = () => { ed.value = list[b.dataset.i][2]; run(); };
  $("#run").onclick = run;
  ed.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") run(); });
  ed.value = list[0][2];
  run();
}

function cell(v) {
  if (v === null || v === undefined) return `<span class="muted">null</span>`;
  if (typeof v === "object") return `<span class="mono">${esc(JSON.stringify(v))}</span>`;
  return esc(v);
}

function run() {
  const t0 = performance.now();
  try {
    const rows = q($("#cypher").value);
    const cols = rows.length ? Object.keys(rows[0]) : [];
    $("#meta").textContent = `${rows.length} row${rows.length === 1 ? "" : "s"} · ${(performance.now() - t0).toFixed(1)} ms`;
    $("#out").innerHTML = rows.length
      ? `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">No rows.</div>`;
  } catch (e) {
    $("#meta").textContent = "";
    $("#out").innerHTML = `<div class="err">${esc(e.message)}</div>`;
  }
}

// ---------------------------------------------------------------- boot
async function boot() {
  await init();
  const ws = new URLSearchParams(location.search).get("ws") || localStorage.getItem("flaggraph.ws") || "acme-shop";
  await loadWorkspace(ws);
  $("#dataset").onchange = async (e) => {
    await loadWorkspace(e.target.value);
    location.hash = "#/overview";
    route();
  };
  window.addEventListener("hashchange", route);
  route();
}

boot().catch((e) => {
  setEngine("error", "Relate failed to load");
  view.innerHTML = `<div class="page"><div class="card"><div class="err">${esc(e.message)}</div></div></div>`;
  console.error(e);
});
