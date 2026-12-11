// Value-flow diagram for one flag, drawn from live Cypher against Relate:
// readers -> flag -> config fields / parameters -> decided branches -> what loses its last caller.
import { q, S } from "./state.js";
import { $, $$, esc, md, short } from "./ui.js";

export const FLOW_QUERIES = `// who reads the flag
MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn, r.line
// where its value flows: config fields, call arguments, parameters
MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x) RETURN DISTINCT x.id
MATCH (a)-[r:FLOWS_TO]->(b) WHERE a.id IN $ids RETURN a, r.neg, b
// which branches those values decide
MATCH (a)-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function) WHERE a.id IN $ids RETURN a, b, fn
// what loses its last caller
MATCH (a:Function)-[k:CALLS|REFERENCES]->(b:Function) WHERE b.id IN $orphans RETURN a, b, k.arms`;

/** The value-flow graph for one flag: {nodes: Map, edges: []}, every node and edge read from Relate. */
export function buildFlow(key, p) {
  const fid = `flag:${key}`;
  const nodes = new Map();
  const edges = [];
  const add = (id, kind, name, col, extra = {}) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, name, col, ...extra });
    return nodes.get(id);
  };
  add(fid, "Flag", key, 1);
  for (const r of q("MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn.id AS id, fn.name AS name, r.line AS line", { id: fid })) {
    add(r.id, "Function", r.name, 0, { sub: `reads it · line ${r.line}`, readLine: r.line });
    edges.push({ s: r.id, t: fid, label: "READS_FLAG" });
  }
  const ids = q("MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x) RETURN DISTINCT x.id AS id", { id: fid }).map((r) => r.id);
  const flows = q("MATCH (a)-[r:FLOWS_TO]->(b) WHERE a.id IN $ids RETURN a.id AS s, b.id AS t, r.neg AS neg, labels(b) AS lb, b.name AS name, b.fn AS fn", { ids });
  const depth = { [fid]: 0 };
  for (let changed = true, guard = 0; changed && guard < 30; guard++) {
    changed = false;
    for (const f of flows) {
      if (depth[f.s] !== undefined && (depth[f.t] === undefined || depth[f.t] < depth[f.s] + 1)) {
        depth[f.t] = depth[f.s] + 1;
        changed = true;
      }
    }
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
    const fn = pid.slice("param:".length).split("#")[0];
    for (const c of q("MATCH (c:Function)-[k:CALLS]->(:Function {id: $fn}) WHERE NOT c.is_test RETURN c.id AS id, c.name AS name, k.args AS args", { fn })) {
      const arg = (c.args || [])[idx] || "";
      if (arg.startsWith("field:") || arg.startsWith("flag:") || nodes.has(c.id)) continue;
      add(c.id, "Function", c.name, Math.max(0, pn.col - 1), { sub: "other caller", cls: "blocked" });
      edges.push({ s: c.id, t: pid, label: "passes another value" });
    }
  }
  const maxCol = Math.max(1, ...[...nodes.values()].map((n) => n.col));
  const decided = new Set((p.steps || []).filter((s) => ["remove_branch", "unwrap_branch"].includes(s.kind)).map((s) => `${s.file}:${s.line}`));
  const branchCol = maxCol + 1;
  for (const g of q(`MATCH (a)-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function) WHERE a.id IN $ids
                     RETURN a.id AS s, b.id AS b, b.condition AS cond, b.kind AS kind, b.line AS line, b.file AS file, fn.name AS fname, g.neg AS neg`, { ids })) {
    add(g.b, "Branch", g.cond.replace(/\s+/g, " "), branchCol, {
      sub: `${g.kind.replace("_", " ")} in ${g.fname} :${g.line}`,
      cls: decided.has(`${g.file}:${g.line}`) ? "decided" : "",
    });
    edges.push({ s: g.s, t: g.b, label: g.neg ? "GUARDS (not)" : "GUARDS" });
  }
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
        if (col[c.s] !== undefined && orphans.includes(c.s) && !from[c.t] && (col[c.t] === undefined || col[c.t] < col[c.s] + 1)) {
          col[c.t] = col[c.s] + 1;
          changed = true;
        }
      }
    }
    for (const c of calls) if (col[c.t] !== undefined) add(c.t, "Function", c.name, col[c.t], { sub: `deleted · ${c.loc} lines`, cls: "dead" });
    const seen = new Set();
    for (const [t, b] of Object.entries(from)) edges.push({ s: b, t, label: "only caller" });
    for (const c of calls) {
      const k = `${c.s}>${c.t}`;
      if (!seen.has(k) && orphans.includes(c.s) && nodes.has(c.s) && nodes.has(c.t) && !from[c.t]) {
        edges.push({ s: c.s, t: c.t, label: "CALLS" });
        seen.add(k);
      }
    }
  }
  return { nodes, edges };
}

// ---------------------------------------------------------------- interactive view
const W = 200, H = 54, GX = 64, GY = 16, PAD = 22;
const SVGNS = "http://www.w3.org/2000/svg";
const MONO = "ui-monospace, Menlo, monospace";

const accent = (n) => (n.cls === "dead" || n.cls === "decided" ? "#c4314b" : n.cls === "blocked" ? "#d9a400"
  : { Flag: "#215bd6", ConfigField: "#0f8b8d", Param: "#7a4fd6" }[n.kind] || "#8b93a3");

function layout(nodes) {
  const cols = {};
  for (const n of nodes.values()) (cols[n.col] ||= []).push(n);
  Object.keys(cols).map(Number).sort((a, b) => a - b).forEach((c, i) => {
    cols[c].forEach((n, j) => { n.x = PAD + i * (W + GX); n.y = PAD + j * (H + GY); n.x0 = n.x; n.y0 = n.y; });
  });
}

function bounds(nodes) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const n of nodes.values()) { x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + W); y2 = Math.max(y2, n.y + H); }
  return { x1: x1 - PAD, y1: y1 - PAD, x2: x2 + PAD, y2: y2 + PAD };
}

/** Pick ports by relative position so edges stay readable after a node is dragged. */
function route(a, b) {
  if (b.x >= a.x + W * 0.6) {
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x - 2, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
    return { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, lx: mx, ly: (y1 + y2) / 2 - 5 };
  }
  if (b.x + W * 0.6 <= a.x) {
    const x1 = a.x, y1 = a.y + H / 2, x2 = b.x + W + 2, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
    return { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, lx: mx, ly: (y1 + y2) / 2 - 5 };
  }
  const down = b.y >= a.y;
  const x1 = a.x + W / 2, y1 = down ? a.y + H : a.y, x2 = b.x + W / 2, y2 = down ? b.y - 2 : b.y + H + 2, k = down ? 30 : -30;
  return { d: `M${x1},${y1} C${x1},${y1 + k} ${x2},${y2 - k} ${x2},${y2}`, lx: (x1 + x2) / 2 + 6, ly: (y1 + y2) / 2 };
}

const el = (tag, attrs = {}, text) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
};

/**
 * Render the flow into `root` as an interactive graph: drag boxes, pan the background, zoom with the
 * buttons or ctrl/⌘ + scroll, hover to trace neighbours, click a box to inspect it.
 */
export function mountFlow(root, key, p) {
  const { nodes, edges } = buildFlow(key, p);
  layout(nodes);
  const list = [...nodes.values()];
  list.forEach((n, i) => { n.i = i; n.nb = new Set(); });
  const live = edges.filter((e) => nodes.has(e.s) && nodes.has(e.t));
  live.forEach((e, i) => { e.i = i; nodes.get(e.s).nb.add(e.t); nodes.get(e.t).nb.add(e.s); });
  const b0 = bounds(nodes);
  
  root.innerHTML = `<div class="flow-wrap">
    <div class="diagram">
      <div class="flow-tools">
        <button class="btn xs" data-z="in" title="Zoom in">+</button><button class="btn xs" data-z="out" title="Zoom out">−</button>
        <button class="btn xs" data-z="fit" title="Fit to view">Fit</button><button class="btn xs" data-z="reset" title="Put every box back">Reset layout</button>
      </div>
      <div class="flow-hint">drag boxes · drag background to pan · ctrl/⌘ + scroll to zoom · click a box to inspect</div>
    </div>
    <aside class="inspector" id="inspector" aria-live="polite"></aside></div>`;
  const host = $(".diagram", root);
  const svg = el("svg", { width: "100%", height: "100%", "font-family": "Inter, -apple-system, sans-serif", "font-size": "12" });
  svg.innerHTML = `<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#a3aab7"/></marker>
    <marker id="ar-hl" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#215bd6"/></marker></defs>`;
  const vp = el("g");
  const gEdges = el("g"), gLabels = el("g", { class: "edge-labels" }), gNodes = el("g");
  vp.append(gEdges, gLabels, gNodes);
  svg.append(vp);
  host.prepend(svg);

  const showAllLabels = live.length <= 24;
  const edgeEls = live.map((e) => {
    const path = el("path", { fill: "none", stroke: "#b7bdc8", "stroke-width": "1.3", "marker-end": "url(#ar)", class: "edge" });
    const label = el("text", { "text-anchor": "middle", fill: "#6f7787", "font-size": "9.5", "font-family": MONO, class: `elabel${showAllLabels ? "" : " hide"}` }, e.label);
    gEdges.append(path);
    gLabels.append(label);
    return { path, label };
  });
  const drawEdge = (e) => {
    const r = route(nodes.get(e.s), nodes.get(e.t));
    edgeEls[e.i].path.setAttribute("d", r.d);
    edgeEls[e.i].label.setAttribute("x", r.lx);
    edgeEls[e.i].label.setAttribute("y", r.ly);
  };
  const nodeEls = list.map((n) => {
    const c = accent(n), dead = n.cls === "dead" || n.cls === "decided";
    const name = n.name.length > 27 ? `${n.name.slice(0, 26)}…` : n.name;
    const g = el("g", { class: "node", "data-i": n.i, tabindex: "0", role: "button", "aria-label": `${n.kind} ${n.name}` });
    g.innerHTML = `<title>${esc(n.id)}</title>
      <rect class="box" width="${W}" height="${H}" rx="8" fill="${dead ? "#fff5f6" : "#ffffff"}" stroke="${dead ? c : "#dde1e7"}" ${dead ? 'stroke-dasharray="5 3"' : ""}/>
      <rect x="0" y="8" width="3" height="${H - 16}" rx="1.5" fill="${c}"/>
      <text x="14" y="17" fill="${c}" font-size="10" font-weight="600" letter-spacing=".04em">${esc(n.kind.toUpperCase())}</text>
      <text x="14" y="33" fill="#16191f" font-family="${MONO}" font-size="12">${esc(name)}</text>
      <text x="14" y="46" fill="#6f7787" font-size="10.5">${esc((n.sub || "").slice(0, 34))}</text>`;
    gNodes.append(g);
    return g;
  });
  const place = (n) => nodeEls[n.i].setAttribute("transform", `translate(${n.x},${n.y})`);
  const redraw = () => { list.forEach(place); live.forEach(drawEdge); };
  redraw();

  // ---- camera
  let cam = { x: 0, y: 0, k: 1 };
  const apply = () => vp.setAttribute("transform", `translate(${cam.x},${cam.y}) scale(${cam.k})`);
  const zoomAt = (f, cx, cy) => {
    const k = Math.min(2.5, Math.max(0.2, cam.k * f));
    cam = { x: cx - ((cx - cam.x) * k) / cam.k, y: cy - ((cy - cam.y) * k) / cam.k, k };
    apply();
  };
  const fit = () => {
    const b = bounds(nodes), r = host.getBoundingClientRect();
    const k = Math.min(1, r.width / (b.x2 - b.x1), r.height / (b.y2 - b.y1));
    cam = { k, x: (r.width - (b.x2 - b.x1) * k) / 2 - b.x1 * k, y: Math.max(0, (r.height - (b.y2 - b.y1) * k) / 2) - b.y1 * k };
    apply();
  };
  const fitWidth = () => {
    const w = host.getBoundingClientRect().width;
    const k = Math.max(0.55, Math.min(1, w / (b0.x2 - b0.x1)));
    host.style.height = `${Math.round(Math.max(440, Math.min((b0.y2 - b0.y1) * k + 56, 640)))}px`;
    cam = { k, x: Math.max(0, (w - (b0.x2 - b0.x1) * k) / 2) - b0.x1 * k, y: 0 };
    apply();
  };
  fitWidth();
  for (const b of $$("[data-z]", root)) {
    b.onclick = () => {
      const r = host.getBoundingClientRect();
      if (b.dataset.z === "in") zoomAt(1.25, r.width / 2, r.height / 2);
      else if (b.dataset.z === "out") zoomAt(0.8, r.width / 2, r.height / 2);
      else if (b.dataset.z === "fit") fit();
      else { list.forEach((n) => { n.x = n.x0; n.y = n.y0; }); redraw(); fitWidth(); }
    };
  }
  host.addEventListener("wheel", (ev) => {
    const r = host.getBoundingClientRect();
    if (!(ev.ctrlKey || ev.metaKey)) return; // plain scrolling keeps scrolling the page
    zoomAt(Math.exp(-ev.deltaY * 0.01), ev.clientX - r.left, ev.clientY - r.top);
    ev.preventDefault();
  }, { passive: false });

  // ---- highlight
  let selected = null;
  const focus = (n) => {
    svg.classList.toggle("focus", !!n);
    nodeEls.forEach((g, i) => g.classList.toggle("hl", !!n && (i === n.i || n.nb.has(list[i].id))));
    nodeEls.forEach((g, i) => g.classList.toggle("sel", !!selected && i === selected.i));
    live.forEach((e) => {
      const on = !!n && (e.s === n.id || e.t === n.id);
      edgeEls[e.i].path.classList.toggle("hl", on);
      edgeEls[e.i].path.setAttribute("marker-end", on ? "url(#ar-hl)" : "url(#ar)");
      edgeEls[e.i].label.classList.toggle("hl", on && n.nb.size <= 12);
    });
  };
  const drawer = $("#inspector", root);
  const select = (n) => {
    selected = n;
    focus(n);
    drawer.classList.toggle("open", !!n);
    if (!n) return;
    inspect(drawer, n, p, (id) => { const m = nodes.get(id); if (m) select(m); }, () => select(null));
    centerOn(n);
  };
  // keep the selected box in the part of the graph the drawer does not cover
  const centerOn = (n) => {
    const r = host.getBoundingClientRect();
    const visW = r.width - (r.width > 760 ? drawer.offsetWidth : 0);
    const sx = cam.x + (n.x + W / 2) * cam.k, sy = cam.y + (n.y + H / 2) * cam.k;
    const hw = (W / 2) * cam.k, hh = (H / 2) * cam.k;
    if (sx - hw < 10 || sx + hw > visW - 10) cam.x += visW / 2 - sx;
    if (sy - hh < 10 || sy + hh > r.height - 10) cam.y += r.height / 2 - sy;
    apply();
  };

  // ---- pointer: drag a node, or pan the background
  let drag = null;
  svg.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    const g = ev.target.closest(".node");
    drag = { g, n: g ? list[g.dataset.i] : null, sx: ev.clientX, sy: ev.clientY, moved: false, cx: cam.x, cy: cam.y };
    if (drag.n) { drag.nx = drag.n.x; drag.ny = drag.n.y; }
    svg.setPointerCapture(ev.pointerId);
    svg.classList.add("grabbing");
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!drag) {
      const g = ev.target.closest?.(".node");
      if (!selected) focus(g ? list[g.dataset.i] : null);
      return;
    }
    const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.n) {
      drag.n.x = drag.nx + dx / cam.k;
      drag.n.y = drag.ny + dy / cam.k;
      place(drag.n);
      for (const e of live) if (e.s === drag.n.id || e.t === drag.n.id) drawEdge(e);
    } else { cam.x = drag.cx + dx; cam.y = drag.cy + dy; apply(); }
  });
  const end = () => {
    if (!drag) return;
    if (!drag.moved) select(drag.n || null);
    drag = null;
    svg.classList.remove("grabbing");
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  svg.addEventListener("pointerleave", () => { if (!drag && !selected) focus(null); });
  svg.addEventListener("keydown", (ev) => {
    const g = ev.target.closest?.(".node");
    if (g && (ev.key === "Enter" || ev.key === " ")) { select(list[g.dataset.i]); ev.preventDefault(); }
    if (ev.key === "Escape") select(null);
  });

  select(null);
}

// ---------------------------------------------------------------- inspector
const NEIGHBOURS = `MATCH (n:Entity {id: $id})-[r]->(m) RETURN 'out' AS dir, type(r) AS rel, r.line AS line, m.id AS id, labels(m) AS labels, coalesce(m.name, m.key, m.condition, m.path) AS name LIMIT 40
MATCH (m)-[r]->(n:Entity {id: $id}) RETURN 'in' AS dir, type(r) AS rel, r.line AS line, m.id AS id, labels(m) AS labels, coalesce(m.name, m.key, m.condition, m.path) AS name LIMIT 40`;

const one = (cypher, params) => q(cypher, params)[0] || null;
const kindOf = (labels) => (labels || []).find((l) => l !== "Entity") || "Node";

/** Where the node's code is: {file, from, to, marks: Map(line -> "dead" | "edit" | "read")} */
function codeSpan(n, p) {
  const steps = p.steps || [];
  const markSteps = (marks, file, from, to) => {
    for (const s of steps) {
      if (s.file !== file || s.line == null || s.line < from || s.line > to) continue;
      if (s.dead_start != null) for (let l = s.dead_start; l <= s.dead_end; l++) marks.set(l, "dead");
      if (s.kind === "delete_function") continue;
      if (!marks.has(s.line)) marks.set(s.line, s.kind === "remove_branch" ? "dead" : "edit");
    }
  };
  if (n.kind === "Function") {
    const f = one("MATCH (f:Function {id: $id}) RETURN f.file AS file, f.start AS start, f.end AS end", { id: n.id });
    if (!f || f.start == null) return null;
    const marks = new Map();
    if (n.cls === "dead") for (let l = f.start; l <= f.end; l++) marks.set(l, "dead");
    else {
      for (const r of q("MATCH (f:Function {id: $id})-[r:READS_FLAG]->(:Flag) RETURN r.line AS line", { id: n.id })) marks.set(r.line, "read");
      markSteps(marks, f.file, f.start, f.end);
    }
    return { file: f.file, from: f.start, to: f.end, marks };
  }
  if (n.kind === "Branch") {
    const b = one("MATCH (b:Branch {id: $id}) RETURN b.file AS file, b.line AS line, b.then_end AS te, b.else_end AS ee", { id: n.id });
    if (!b) return null;
    const to = Math.max(b.line, b.ee || 0, b.te || 0);
    const marks = new Map();
    markSteps(marks, b.file, b.line, b.line);
    if (!marks.size) marks.set(b.line, "read");
    return { file: b.file, from: b.line, to, marks };
  }
  if (n.kind === "Param") {
    const f = one("MATCH (x:Param {id: $id}) MATCH (f:Function {id: x.fn}) RETURN f.file AS file, f.start AS start, f.end AS end", { id: n.id });
    if (!f || f.start == null) return null;
    return { file: f.file, from: f.start, to: Math.min(f.end, f.start + 12), marks: new Map([[f.start, n.cls === "blocked" ? "edit" : n.cls === "dead" ? "dead" : "read"]]) };
  }
  return null;
}

/** Plan steps and warnings that concern this node. */
function issues(n, p) {
  const steps = p.steps || [];
  const out = [];
  if (n.kind === "Flag") {
    const f = one("MATCH (f:Flag {id: $id}) RETURN f.status AS status, f.description AS d, f.days_unchanged AS days, f.in_service AS svc", { id: n.id }) || {};
    if (f.d) out.push(["info", f.d]);
    if (f.status) out.push([f.status === "stale" || f.status === "missing" ? "danger" : "info", `Status: ${f.status}${f.days != null ? `, unchanged for ${f.days} days` : ""}${f.svc === false ? ", not in the flag service" : ""}.`]);
    for (const s of steps) if (!s.file) out.push(["step", s.text]);
    return out;
  }
  if (n.kind === "Function") {
    for (const s of steps) if (s.fn === n.id) out.push(["step", s.text, s]);
  } else if (n.kind === "Branch") {
    const b = one("MATCH (b:Branch {id: $id}) RETURN b.file AS file, b.line AS line", { id: n.id });
    for (const s of steps) if (b && s.file === b.file && s.line === b.line) out.push(["step", s.text, s]);
  } else if (n.kind === "Param" || n.kind === "ConfigField") {
    for (const s of steps) if (s.text.includes(`\`${n.name}\``) && (n.kind === "ConfigField" || s.fn === n.id.slice(6).replace(/#\d+$/, ""))) out.push(["step", s.text, s]);
  }
  for (const b of p.blockers || []) if (b.param === n.id) out.push(["warn", `Kept: other callers pass ${b.other_sources.join(", ")}, so this parameter cannot be removed.`]);
  if (n.cls === "dead" && !out.length) out.push(["danger", "Deleted by the cleanup: nothing else calls it."]);
  if (n.cls === "blocked" && !out.some((o) => o[0] === "warn")) out.push(["warn", "Kept: it passes a different value, so the flag's value is not the only input here."]);
  return out;
}

/** Where a file lives on GitHub for the current workspace, or null (local folders). */
export function githubUrl(file, from, to) {
  const g = S.ws?.gh;
  if (!g || !file) return null;
  const path = `${g.prefix || ""}${file}`.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${g.owner}/${g.repo}/blob/${g.sha}/${path}${from ? `#L${from}${to && to !== from ? `-L${to}` : ""}` : ""}`;
}

const sources = new Map();
async function sourceOf(file) {
  if (S.ws?.kind !== "example") {
    const f = S.session?.files?.find((x) => x.path === file);
    if (f) return f.text;
  }
  const g = S.ws?.gh;
  if (!g) return null;
  const url = `https://raw.githubusercontent.com/${g.owner}/${g.repo}/${g.sha}/${`${g.prefix || ""}${file}`.split("/").map(encodeURIComponent).join("/")}`;
  if (!sources.has(url)) sources.set(url, fetch(url).then((r) => (r.ok ? r.text() : null)).catch(() => null));
  return sources.get(url);
}

const TONE = { step: "", info: "info", danger: "danger", warn: "warn" };
const MAX_LINES = 80;

function inspect(box, n, p, go, close) {
  const span = codeSpan(n, p);
  const gh = span ? githubUrl(span.file, span.from, span.to) : null;
  const iss = issues(n, p);
  const nb = q(NEIGHBOURS.split("\n")[0], { id: n.id }).concat(q(NEIGHBOURS.split("\n")[1], { id: n.id }));
  box.innerHTML = `<div class="insp-head"><button class="insp-close" aria-label="Close">×</button><span class="tag" style="color:${accent(n)}">${esc(n.kind)}</span>
      <div class="insp-name mono">${esc(n.name)}</div>
      ${span ? `<div class="insp-loc"><span class="chip">${esc(span.file)}:${span.from}${span.to !== span.from ? `–${span.to}` : ""}</span>
        ${gh ? `<a class="btn xs" href="${esc(gh)}" target="_blank" rel="noopener">Open on GitHub ↗</a>` : ""}</div>` : ""}</div>
    ${iss.length ? `<div class="insp-sec"><h3>What the cleanup does</h3><ul class="insp-issues">${iss.map(([t, text]) =>
      `<li class="${TONE[t] || ""}">${md(text)}</li>`).join("")}</ul></div>` : `<div class="insp-sec"><h3>What the cleanup does</h3><p class="muted small">Nothing changes here; it only carries the value.</p></div>`}
    ${span ? `<div class="insp-sec"><h3>Code <span class="muted small"><i class="k m-dead"></i>deleted <i class="k m-edit"></i>edited <i class="k m-read"></i>reads the flag</span></h3><div class="insp-code" id="insp-code"><div class="muted small">Loading ${esc(span.file)}…</div></div></div>` : ""}
    <div class="insp-sec"><h3>In the graph <span class="muted small">${nb.length} relationship${nb.length === 1 ? "" : "s"}</span></h3>
      <ul class="insp-nb">${nb.slice(0, 30).map((r) => `<li><span class="mono rel">${r.dir === "out" ? `-[:${esc(r.rel)}]→` : `←[:${esc(r.rel)}]-`}</span>
        <a href="#" data-go="${esc(r.id)}"><span class="kind">${esc(kindOf(r.labels))}</span> ${esc(short(r.name ?? r.id))}</a>${r.line != null ? `<span class="muted small">:${r.line}</span>` : ""}</li>`).join("")}</ul>
      <button class="btn xs" id="insp-query">Open this query in the Query tab</button></div>`;
  $(".insp-close", box).onclick = close;
  for (const a of $$("[data-go]", box)) a.onclick = (ev) => { ev.preventDefault(); go(a.dataset.go); };
  $("#insp-query", box).onclick = () => {
    sessionStorage.setItem("fg.query", `MATCH (n:Entity {id: '${n.id.replace(/'/g, "\\'")}'})-[r]-(m)\nRETURN type(r) AS rel, labels(m) AS labels, coalesce(m.name, m.key, m.condition, m.path) AS name, m.file AS file\nLIMIT 50`);
    location.hash = "#/query";
  };
  if (span) {
    sourceOf(span.file).then((text) => {
      const target = $("#insp-code", box);
      if (!target || box.dataset.node !== n.id) return;
      if (text == null) { target.innerHTML = `<div class="muted small">Source not available here${gh ? `; <a href="${esc(gh)}" target="_blank" rel="noopener">view it on GitHub</a>` : ""}.</div>`; return; }
      const lines = text.split("\n");
      const from = Math.max(1, span.from - 2), to = Math.min(lines.length, span.to + 2, from + MAX_LINES - 1);
      let html = "";
      for (let l = from; l <= to; l++) html += `<div class="cl${span.marks.has(l) ? ` m-${span.marks.get(l)}` : ""}"><span class="ln">${l}</span><span class="tx">${esc(lines[l - 1]) || " "}</span></div>`;
      if (to < span.to) html += `<div class="cl more"><span class="ln"></span><span class="tx">… ${span.to - to} more lines${gh ? ` on <a href="${esc(gh)}" target="_blank" rel="noopener">GitHub</a>` : ""}</span></div>`;
      target.innerHTML = `<pre class="code">${html}</pre>`;
    });
  }
  box.dataset.node = n.id;
}
