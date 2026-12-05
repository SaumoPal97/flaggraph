// Value-flow diagram for one flag, drawn from live Cypher against Relate:
// readers -> flag -> config fields / parameters -> decided branches -> what loses its last caller.
import { q } from "./state.js";
import { esc, short } from "./ui.js";

export const FLOW_QUERIES = `// who reads the flag
MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn, r.line
// where its value flows: config fields, call arguments, parameters
MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x) RETURN DISTINCT x.id
MATCH (a)-[r:FLOWS_TO]->(b) WHERE a.id IN $ids RETURN a, r.neg, b
// which branches those values decide
MATCH (a)-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function) WHERE a.id IN $ids RETURN a, b, fn
// what loses its last caller
MATCH (a:Function)-[k:CALLS|REFERENCES]->(b:Function) WHERE b.id IN $orphans RETURN a, b, k.arms`;

export function diagram(key, p) {
  const fid = `flag:${key}`;
  const nodes = new Map();
  const edges = [];
  const add = (id, kind, name, col, extra = {}) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, name, col, ...extra });
    return nodes.get(id);
  };
  add(fid, "Flag", key, 1);
  for (const r of q("MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id}) RETURN fn.id AS id, fn.name AS name, r.line AS line", { id: fid })) {
    add(r.id, "Function", r.name, 0, { sub: `reads it · line ${r.line}` });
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
  return svg(nodes, edges);
}

function svg(nodes, edges) {
  const W = 200, H = 54, GX = 64, GY = 16, PAD = 22;
  const cols = {};
  for (const n of nodes.values()) (cols[n.col] ||= []).push(n);
  const keys = Object.keys(cols).map(Number).sort((a, b) => a - b);
  let rowsMax = 0;
  keys.forEach((c, i) => {
    cols[c].forEach((n, j) => { n.x = PAD + i * (W + GX); n.y = PAD + j * (H + GY); });
    rowsMax = Math.max(rowsMax, cols[c].length);
  });
  const width = PAD * 2 + keys.length * (W + GX) - GX;
  const height = PAD * 2 + rowsMax * (H + GY) - GY;
  const accent = (n) => (n.cls === "dead" || n.cls === "decided" ? "#c4314b" : n.cls === "blocked" ? "#d9a400"
    : { Flag: "#215bd6", ConfigField: "#0f8b8d", Param: "#7a4fd6" }[n.kind] || "#8b93a3");
  let out = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, sans-serif" font-size="12">
    <defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#a3aab7"/></marker></defs>`;
  for (const e of edges) {
    const a = nodes.get(e.s), b = nodes.get(e.t);
    if (!a || !b) continue;
    const back = b.x <= a.x;
    const x1 = back ? a.x + W / 2 : a.x + W, y1 = back ? a.y + H : a.y + H / 2;
    const x2 = back ? b.x + W / 2 : b.x, y2 = back ? b.y : b.y + H / 2;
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
