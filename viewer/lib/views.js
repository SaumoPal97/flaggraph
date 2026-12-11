// Overview, Flags, flag detail and Query views. All data comes from Cypher against Relate (S.store).
import { FLOW_QUERIES, mountFlow } from "./diagram.js";
import { getPlan, q, S, statusOf } from "./state.js";
import { $, $$, badge, bindCopies, copy, esc, icon, md, ms, num, serves, shareLink, short, STATUS_LABEL } from "./ui.js";

const view = () => $("#view");
const kpi = (label, value, hint) =>
  `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="hint">${esc(hint)}</div></div>`;
const codeOnly = () => S.ws?.flagSource === "code-only";

function relateStrip() {
  const c = S.store.counts();
  const t = S.ws.timings || {};
  const built = (t.write ?? 0) + (t.parse ?? 0);
  return `<a class="relate-strip" href="#/relate">
    <span class="relate-mark">R</span>
    <span><b>Graph in Relate</b> · ${num(c.nodes)} nodes · ${num(c.rels)} relationships · built in ${ms(built)} in this tab · ${num(S.store.log.length)} Cypher queries so far</span>
    <span class="right">Under the hood →</span></a>`;
}

function bindRowClicks() {
  for (const tr of $$("tr[data-flag]", view())) tr.onclick = () => (location.hash = `#/flag/${encodeURIComponent(tr.dataset.flag)}`);
}

// ---------------------------------------------------------------- overview
export function renderOverview() {
  const ws = S.ws;
  const head = `<div class="page-head"><div>
      <h1>Overview</h1>
      <p>${esc(ws.label)} · ${ws.generated_at ? `indexed ${esc(ws.generated_at)} · ` : ""}${num(ws.totals?.files)} files, ${num(ws.totals?.functions)} functions</p>
    </div><div class="actions"><a class="btn" href="#/setup">${icon.plus}Analyze another repo</a><a class="btn primary" href="#/flags">Review flags</a></div></div>`;
  const note = ws.note ? `<div class="notice"><span>ⓘ</span><span>${ws.note}</span></div>` : "";
  view().innerHTML = `<div class="page">${head}${relateStrip()}${note}${codeOnly() ? overviewCodeOnly() : overviewWithState()}</div>`;
  bindRowClicks();
}

function overviewWithState() {
  const flags = S.flags.map((f) => ({ ...f, st: statusOf(f) }));
  const inCode = S.stale.filter((s) => s.files > 0);
  const dead = inCode.reduce((a, s) => a + s.dead_lines, 0);
  const teams = new Set(inCode.flatMap((s) => s.owners));
  const count = (st) => flags.filter((f) => f.st === st).length;
  const top = [...inCode].sort((a, b) => b.dead_lines - a.dead_lines).slice(0, 8);
  const max = Math.max(1, ...top.map((t) => t.dead_lines));
  const order = ["stale", "missing", "unreferenced", "recent", "active"];
  const colors = { stale: "var(--stale)", missing: "var(--missing)", unreferenced: "#9aa1ad", recent: "#d9b200", active: "#1aa260" };
  return `<div class="grid kpis">
      ${kpi("Stale flags in code", count("stale"), "serve one value, unchanged 30+ days")}
      ${kpi("Dead code removable", `${num(dead)} lines`, `across ${inCode.length} flag cleanups`)}
      ${kpi("Missing from flag service", count("missing"), "read in code, unknown to the service")}
      ${kpi("Teams to involve", teams.size || "–", teams.size ? "from CODEOWNERS" : "no CODEOWNERS found")}
    </div>
    <div class="grid two">
      <section class="card">
        <div class="card-head"><h2>Top cleanup opportunities</h2><span class="sub">ranked by dead code removed</span><a class="right" href="#/flags">All flags →</a></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Flag</th><th>Always</th><th class="num">Unchanged</th><th class="num">Dead lines</th><th class="num">Files</th><th>Owners</th></tr></thead>
          <tbody>${top.map((s) => `<tr class="click" data-flag="${esc(s.key)}">
            <td><span class="key">${esc(s.key)}</span>${s.blocked ? ` <span class="tag">partial</span>` : ""}</td>
            <td><span class="chip">${serves(s.value)}</span></td>
            <td class="num">${s.status === "missing" ? "–" : `${s.days_unchanged}d`}</td>
            <td class="num"><div class="bar-cell">${num(s.dead_lines)}<div class="bar-track"><div class="bar" style="width:${(100 * s.dead_lines) / max}%"></div></div></div></td>
            <td class="num">${s.files}</td><td class="muted owners" title="${esc(s.owners.join(", "))}">${esc(s.owners.length > 1 ? `${s.owners[0]} +${s.owners.length - 1}` : s.owners[0] || "–")}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No stale flags.</td></tr>`}</tbody>
        </table></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>Flag health</h2><span class="sub">${flags.length} flags</span></div>
        <div class="card-body">
          <div class="stack">${order.map((st) => `<span style="width:${(100 * count(st)) / Math.max(1, flags.length)}%;background:${colors[st]}"></span>`).join("")}</div>
          <div class="legend">${order.map((st) => `<div><span class="sw" style="background:${colors[st]}"></span>${STATUS_LABEL[st]}<b>${count(st)}</b></div>`).join("")}</div>
        </div>
        ${howItWorks()}
      </section>
    </div>`;
}

function overviewCodeOnly() {
  const rows = q(`MATCH (f:Flag)<-[r:READS_FLAG]-(fn:Function)
                  WITH f, count(r) AS reads, count(DISTINCT fn.file) AS files
                  OPTIONAL MATCH (f)-[:FLOWS_TO*0..8]->()-[:GUARDS]->(b:Branch)
                  RETURN f.key AS key, reads, files, count(DISTINCT b) AS branches ORDER BY branches DESC, reads DESC, key`);
  const branches = rows.reduce((a, r) => a + r.branches, 0);
  return `<div class="notice"><span>ⓘ</span><span>No flag state was provided, so FlagGraph cannot tell which flags are stale yet. Open any flag to plan its retirement at <code>true</code> or <code>false</code>, or <a href="#/setup">add your flag tool's export</a> to rank stale flags automatically.</span></div>
    <div class="grid kpis">
      ${kpi("Flags found in code", rows.length, "string-keyed reads through your flag SDK")}
      ${kpi("Flag reads", num(rows.reduce((a, r) => a + r.reads, 0)), `in ${num(new Set(q("MATCH (fn:Function)-[:READS_FLAG]->() RETURN DISTINCT fn.file AS f").map((r) => r.f)).size)} files`)}
      ${kpi("Branches decided by flags", num(branches), "if / ternary / && / early return")}
      ${kpi("Teams in CODEOWNERS", num(q("MATCH (t:Team) RETURN count(t) AS n")[0].n) || "–", "who reviews each cleanup")}
    </div>
    <div class="grid two">
      <section class="card">
        <div class="card-head"><h2>Flags in code</h2><span class="sub">plan a retirement to see what it deletes</span></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Flag</th><th class="num">Reads</th><th class="num">Files</th><th class="num">Branches</th><th>Plan retirement at</th></tr></thead>
          <tbody>${rows.map((r) => `<tr class="click" data-flag="${esc(r.key)}"><td><span class="key">${esc(r.key)}</span></td>
            <td class="num">${r.reads}</td><td class="num">${r.files}</td><td class="num">${r.branches}</td>
            <td><a class="chip" href="#/flag/${encodeURIComponent(r.key)}/plan/true" onclick="event.stopPropagation()">true</a> <a class="chip" href="#/flag/${encodeURIComponent(r.key)}/plan/false" onclick="event.stopPropagation()">false</a></td></tr>`).join("")
              || `<tr><td colspan="5" class="empty">No flag reads found. Check the flag-reading functions in <a href="#/setup">Setup</a>.</td></tr>`}</tbody>
        </table></div>
      </section>
      <section class="card">${howItWorks()}</section>
    </div>`;
}

const howItWorks = () => `<div class="card-head" style="border-top:1px solid var(--border)"><h2>How it works</h2></div>
  <div class="card-body steps-mini">
    <div><b>1. Index.</b> tree-sitter parses the code; FlagGraph writes flags, value flow, branches and calls into <a href="#/relate">Relate</a>.</div>
    <div><b>2. Plan.</b> Cypher follows each flag's value to what dies, in Relate.</div>
    <div><b>3. Clean up</b> by hand, or with <a href="#/setup">any coding agent over MCP</a>.</div>
    <div><b>4. Verify.</b> <code>flaggraph verify</code> diffs the graph before and after; no LLM needed.</div>
  </div>`;

// ---------------------------------------------------------------- flags table
export function renderFlags() {
  const stale = Object.fromEntries(S.stale.map((s) => [s.key, s]));
  const rows = S.flags.map((f) => ({ ...f, st: statusOf(f), dead: stale[f.key]?.files ? stale[f.key].dead_lines : null, owners: stale[f.key]?.owners || [] }));
  const present = new Set(rows.map((r) => r.st));
  const filters = ["all", ...["stale", "missing", "unreferenced", "recent", "active", "unknown"].filter((f) => present.has(f))];
  if (!filters.includes(S.filter)) S.filter = "all";
  const cols = [["key", "Flag"], ["st", "Status"], ["value", "Serves"], ["rollout", "Rollout", "num"], ["days_unchanged", "Unchanged", "num"],
    ["reads", "Code reads", "num"], ["dead", "Dead lines", "num"], ["owners", "Owners"]];
  view().innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Flags</h1><p>Every flag in the flag service or read in code, with what removing it would delete.</p></div></div>
    <section class="card">
      <div class="toolbar">
        <input type="search" id="search" placeholder="Search flags" value="${esc(S.search)}">
        <div class="seg" id="filters">${filters.map((f) => `<button data-f="${f}" class="${S.filter === f ? "on" : ""}">${f === "all" ? "All" : STATUS_LABEL[f]}</button>`).join("")}</div>
        <span class="muted" id="count" style="margin-left:auto"></span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr>${cols.map(([k, label, cls]) => `<th class="sortable ${cls || ""}" data-k="${k}">${label}<span class="arrow">${S.sort.key === k ? (S.sort.dir < 0 ? "↓" : "↑") : ""}</span></th>`).join("")}</tr></thead>
        <tbody id="rows"></tbody></table></div>
    </section></div>`;
  const draw = () => {
    const term = S.search.toLowerCase();
    const list = rows.filter((r) => (S.filter === "all" || r.st === S.filter) && r.key.toLowerCase().includes(term)).sort((a, b) => {
      const va = a[S.sort.key] ?? -1, vb = b[S.sort.key] ?? -1;
      return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * S.sort.dir || a.key.localeCompare(b.key);
    });
    $("#count").textContent = `${list.length} of ${rows.length}`;
    $("#rows").innerHTML = list.map((r) => `<tr class="click" data-flag="${esc(r.key)}">
      <td><span class="key">${esc(r.key)}</span></td><td>${badge(r.st)}</td><td><span class="chip">${serves(r.value)}</span></td>
      <td class="num">${r.rollout == null ? "–" : `${r.rollout}%`}</td><td class="num">${r.days_unchanged == null ? "–" : `${r.days_unchanged}d`}</td>
      <td class="num">${r.reads}</td><td class="num">${r.dead == null ? "–" : num(r.dead)}</td><td class="muted owners" title="${esc(r.owners.join(", "))}">${esc(r.owners.length > 1 ? `${r.owners[0]} +${r.owners.length - 1}` : r.owners[0] || "–")}</td></tr>`).join("")
      || `<tr><td colspan="8" class="empty">No flags match.</td></tr>`;
    bindRowClicks();
  };
  $("#search").oninput = (e) => { S.search = e.target.value; draw(); };
  for (const b of $$("#filters button")) b.onclick = () => { S.filter = b.dataset.f; renderFlags(); };
  for (const th of $$("th.sortable")) {
    th.onclick = () => {
      S.sort = { key: th.dataset.k, dir: S.sort.key === th.dataset.k ? -S.sort.dir : th.dataset.k === "key" ? 1 : -1 };
      renderFlags();
    };
  }
  draw();
}

// ---------------------------------------------------------------- flag detail
const KIND = {
  inline_flag: ["Inline flag", ""], inline_argument: ["Inline argument", ""], remove_branch: ["Remove branch", "danger"],
  unwrap_branch: ["Unwrap", ""], simplify_condition: ["Simplify", ""], remove_param: ["Remove param", "danger"],
  remove_field: ["Remove field", "danger"], keep_field: ["Keep field", ""], delete_function: ["Delete function", "danger"],
  update_test: ["Update test", ""], remove_local: ["Remove variable", "danger"], delete_flag: ["Flag service", "info"], note: ["Note", "info"],
};

export function renderFlag(key, tab = "plan", assumeArg) {
  const f = S.flags.find((x) => x.key === key);
  if (!f) { view().innerHTML = `<div class="page"><div class="card empty">Unknown flag ${esc(key)}.</div></div>`; return; }
  const st = statusOf(f);
  const assume = assumeArg === "true" ? true : assumeArg === "false" ? false : null;
  const p = getPlan(key, assume);
  const steps = p.steps || [];
  const base = `#/flag/${encodeURIComponent(key)}`;
  const suffix = assume === null ? "" : `/${assume}`;
  const prompt = `Remove the feature flag \`${key}\`${assume === null ? "" : ` (retire it at ${assume})`} using the flaggraph MCP tools: call cleanup_plan("${key}") and follow its steps exactly, call function_context before deleting any function, change nothing else, then call verify_cleanup("${key}") and fix every failure until it passes.`;
  const planMd = `## Remove \`${key}\` (always ${serves(p.value)})\n\n${steps.map((s, i) => `${i + 1}. ${s.text}${s.file ? ` (${s.file}:${s.line ?? ""})` : ""}`).join("\n")}\n`;
  const canAssume = st !== "stale" && st !== "missing";
  const whatIf = canAssume ? `<div class="whatif"><span>Plan a retirement at</span>
      <div class="seg">${[true, false].map((v) => `<a class="${assume === v ? "on" : ""}" href="${base}/${tab}/${v}">${v}</a>`).join("")}</div>
      ${assume !== null ? `<a class="muted" href="${base}/${tab}">clear</a>` : ""}</div>` : "";

  view().innerHTML = `<div class="page">
    <div class="crumbs"><a href="#/flags">Flags</a> / ${esc(key)}</div>
    <div class="page-head"><div>
      <h1 class="mono" style="font-size:20px">${esc(key)}</h1>
      <p>${badge(st)} ${p.assumed ? `<span class="tag info">what-if: retired at ${p.value}</span>` : ""} <span style="margin-left:8px">${esc(p.description || "")}</span></p>
    </div><div class="actions">
      ${whatIf}
      ${shareLink(S.ws, "#") ? `<button class="btn" id="copy-link">${icon.link}Copy link</button>` : ""}
      ${steps.length ? `<button class="btn" id="copy-plan">${icon.copy}Copy plan</button><button class="btn primary" id="copy-prompt">${icon.code}Copy agent prompt</button>` : ""}
    </div></div>
    ${p.verdict !== "clean up" ? `<div class="notice ${["active", "recent", "unknown"].includes(st) ? "warn" : ""}"><span>ⓘ</span><span>${esc(p.verdict)}${canAssume && assume === null ? ": pick true or false above to see what that retirement deletes" : ""}.</span></div>` : ""}
    ${blockerNotice(p)}
    ${assume !== null && S.ws.scope === "relevant" ? `<div class="notice warn"><span>ⓘ</span><span>This snapshot holds only the part of the graph around its flags, so a what-if plan computed here can miss callers elsewhere. Run <code>flaggraph plan ${esc(key)} --assume ${assume}</code> on the full repository for the exact plan.</span></div>` : ""}
    <section class="card"><div class="stats">
      ${stat("Always serves", serves(p.value))}
      ${stat("Unchanged for", p.days_unchanged != null ? `${p.days_unchanged} days` : p.in_service === false ? "not in service" : "–")}
      ${stat("Dead lines removed", num(p.dead_lines || 0))}
      ${stat("Files touched", (p.files || []).length)}
      ${stat("Owners", (p.owners || []).length > 2 ? `${p.owners.slice(0, 2).join(", ")} +${p.owners.length - 2} more` : (p.owners || []).join(", ") || "–")}
    </div></section>
    <div class="tabs">${[["plan", "Plan", steps.length], ["flow", "Value flow"], ["code", "Affected code", (p.files || []).length]].map(([id, label, n]) =>
      `<a data-tab="${id}" class="${tab === id ? "on" : ""}" href="${base}/${id}${suffix}">${label}${n != null ? `<span class="count">${n}</span>` : ""}</a>`).join("")}</div>
    <div id="tab"></div></div>`;
  if ($("#copy-plan")) $("#copy-plan").onclick = () => copy(planMd, "Plan");
  if ($("#copy-link")) $("#copy-link").onclick = () => copy(shareLink(S.ws, `${base}/${tab}${suffix}`), "Link to this plan");
  if ($("#copy-prompt")) $("#copy-prompt").onclick = () => copy(prompt, "Agent prompt");

  const el = $("#tab");
  if (tab === "flow") {
    el.innerHTML = `<section class="card"><div class="card-head"><h2>Where the value goes</h2><span class="sub">every box is a node in the Relate graph, drawn from live Cypher · drag, zoom, click to inspect</span></div>
      <div id="flow"></div>
      <div class="legend-row"><span><span class="sw" style="background:var(--primary)"></span>Flag</span><span><span class="sw" style="background:#0f8b8d"></span>Config field</span>
        <span><span class="sw" style="background:#7a4fd6"></span>Parameter</span><span><span class="sw" style="background:#8b93a3"></span>Branch / function</span>
        <span><span class="sw" style="background:var(--danger)"></span>Deleted by the cleanup</span><span><span class="sw" style="background:#d9a400"></span>Kept: another caller passes a different value</span></div>
      <details class="cypher"><summary>Cypher behind this view</summary><pre>${esc(FLOW_QUERIES)}</pre></details></section>`;
    mountFlow($("#flow"), key, p);
  } else if (tab === "code") {
    el.innerHTML = affected(p, steps.filter((s) => s.kind === "delete_function"));
  } else {
    el.innerHTML = `<section class="card"><ol class="steps">${steps.map((s, i) => {
      const [label, cls] = KIND[s.kind] || [s.kind, ""];
      return `<li><span class="n">${i + 1}</span><span><span class="tag ${cls}">${label}</span></span>
        <div><div class="text">${md(s.text)}</div>${s.file ? `<div class="loc"><span class="chip">${esc(s.file)}${s.line ? `:${s.line}` : ""}</span></div>` : ""}</div></li>`;
    }).join("") || `<li style="display:block" class="empty">${canAssume && assume === null ? "Pick a retirement value above to build the plan." : "Nothing to do for this flag."}</li>`}</ol></section>`;
  }
}

function blockerNotice(p) {
  if (!(p.blockers || []).length) return "";
  const parts = p.blockers.map((b) => {
    const pname = q("MATCH (x:Param {id: $id}) RETURN x.name AS n", { id: b.param })[0]?.n || "?";
    return `parameter <code>${esc(pname)}</code> of <code>${esc(short(b.param.slice(6).replace(/#\d+$/, "")))}</code> stays because other callers pass ${md(b.other_sources.join(", "))}`;
  });
  return `<div class="notice warn"><span>⚠</span><span>Partial cleanup: ${parts.join("; ")}.</span></div>`;
}

const stat = (label, value) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div></div>`;

function affected(p, deleted) {
  const owners = Object.fromEntries(q("UNWIND $files AS f MATCH (:File {path: f})-[:OWNED_BY]->(t:Team) RETURN f AS file, t.name AS team", { files: p.files || [] }).map((r) => [r.file, r.team]));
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

// ---------------------------------------------------------------- query workbench
function presets() {
  const top = S.stale.find((s) => s.files > 0) || S.flags.find((f) => f.reads > 0) || { key: "" };
  const fn = q("MATCH (g:Function)<-[:CALLS]-() WHERE NOT g.is_test RETURN g.id AS id, count(*) AS n ORDER BY n DESC LIMIT 1")[0]?.id || "";
  return [
    ["Flags and where they are read", "flags × reads", "MATCH (f:Flag)<-[r:READS_FLAG]-(fn:Function)\nRETURN f.key AS flag, f.status AS status, fn.name AS function, fn.file AS file, r.line AS line\nORDER BY flag LIMIT 100"],
    ["Follow a flag's value", "variable-length path", `MATCH p = (f:Flag {key: '${top.key}'})-[:FLOWS_TO*0..10]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function)\nRETURN [n IN nodes(p) | coalesce(n.name, n.key)] AS flow, b.condition AS decides, fn.name AS in_function, b.line AS line`],
    ["Every caller of a function", "blast radius", `MATCH (c:Function)-[k:CALLS|REFERENCES]->(g:Function {id: '${fn}'})\nRETURN c.name AS caller, c.file AS file, k.line AS line, k.arms AS inside_branches`],
    ["Branches decided per flag", "aggregation", "MATCH (f:Flag)-[:FLOWS_TO*0..8]->(x)-[:GUARDS]->(b:Branch)\nRETURN f.key AS flag, f.status AS status, count(DISTINCT b) AS branches\nORDER BY branches DESC LIMIT 25"],
    ["Flags missing from the service", "zombie flags", "MATCH (f:Flag {in_service: false})<-[r:READS_FLAG]-(fn:Function)\nRETURN f.key AS flag, fn.file AS file, r.line AS line ORDER BY flag"],
    ["Tests that set a flag", "test impact", "MATCH (t:File)-[m:MENTIONS_FLAG]->(f:Flag)\nRETURN t.path AS test_file, f.key AS flag, f.status AS status, m.line AS line ORDER BY flag"],
    ["Who owns flag code", "CODEOWNERS", "MATCH (f:Flag)<-[:READS_FLAG]-(:Function)<-[:DEFINES]-(:File)-[:OWNED_BY]->(t:Team)\nRETURN t.name AS team, collect(DISTINCT f.key) AS flags ORDER BY team"],
  ];
}

export function renderQuery(initial) {
  const list = presets();
  const labels = q("MATCH (n) UNWIND [l IN labels(n) WHERE l <> 'Entity'] AS label RETURN label, count(*) AS n ORDER BY n DESC");
  const types = q("MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC");
  view().innerHTML = `<div class="page">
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
        <div class="run-row"><button class="btn primary" id="run">Run in Relate</button><span class="muted">⌘/Ctrl + Enter</span><span class="muted" id="meta" style="margin-left:auto"></span></div>
        <div id="out"></div>
      </section>
    </div></div>`;
  const ed = $("#cypher");
  for (const b of $$(".presets button[data-i]")) b.onclick = () => { ed.value = list[b.dataset.i][2]; run(); };
  $("#run").onclick = run;
  ed.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") run(); });
  ed.value = initial || list[0][2];
  run();
}

function cell(v) {
  if (v === null || v === undefined) return `<span class="muted">null</span>`;
  if (typeof v === "object") return `<span class="mono">${esc(JSON.stringify(v))}</span>`;
  return esc(v);
}

function run() {
  try {
    const rows = q($("#cypher").value);
    const entry = S.store.log[S.store.log.length - 1];
    const cols = rows.length ? Object.keys(rows[0]) : [];
    $("#meta").textContent = `${rows.length} row${rows.length === 1 ? "" : "s"} · ${entry.engineMs != null ? `${entry.engineMs.toFixed(2)} ms in Relate` : ms(entry.ms)}`;
    $("#out").innerHTML = rows.length
      ? `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">No rows.</div>`;
  } catch (e) {
    $("#meta").textContent = "";
    $("#out").innerHTML = `<div class="err">${esc(e.message)}</div>`;
  }
  bindCopies();
}
