// Verification, browser edition: a port of flaggraph/verify.py. Compares the graph before and after a
// change; every check is a deterministic query. `bq` / `aq` run Cypher on the before / after graphs.
import { plan } from "./analysis.js";
const last = (s) => String(s).split("::").pop();

const fns = (q) => new Map(q("MATCH (f:Function) WHERE NOT f.is_module RETURN f.id AS id, f.body_hash AS h, f.is_test AS test, f.file AS file").map((r) => [r.id, r]));
const reads = (q) => new Map(q("MATCH (:Function)-[r:READS_FLAG]->(f:Flag) RETURN f.key AS key, count(r) AS n").map((r) => [r.key, r.n]));
const prodCallers = (q) => new Map(q("MATCH (c:Function)-[:CALLS|REFERENCES]->(g:Function) WHERE NOT c.is_test RETURN g.id AS id, count(DISTINCT c) AS n").map((r) => [r.id, r.n]));
function localUses(q) {
  const out = new Map();
  for (const r of q("MATCH (f:Function) WHERE f.locals IS NOT NULL RETURN f.id AS id, f.locals AS locals")) {
    for (const enc of r.locals) {
      const at = enc.indexOf("@");
      const uses = enc.slice(enc.indexOf(":", at) + 1).split(",").filter(Boolean);
      out.set(`${r.id}\0${enc.slice(0, at)}`, uses.length);
    }
  }
  return out;
}

/** Every check reads the two graphs only (`_afterText` is accepted for older callers). */
export function verify(bq, aq, _afterText, key, assume = null) {
  const p = plan(bq, key, assume);
  const allowed = new Set([...(p.functions || []), ...(p.orphans || [])]);
  const allowedTests = new Set(p.tests || []);
  const checks = [];
  const check = (name, ok, detail, severity = "fail") => checks.push({ check: name, ok, severity: ok ? "ok" : severity, detail });

  const left = aq("MATCH (x)-[r:READS_FLAG|MENTIONS_FLAG]->(:Flag {key: $k}) RETURN coalesce(x.id, x.path) AS where, r.line AS line", { k: key });
  check("flag_removed", !left.length, !left.length ? "no references left" : `still referenced: ${left.map((x) => `${x.where}:${x.line}`).join(", ")}`);

  const rb = reads(bq), ra = reads(aq);
  const drift = [...new Set([...rb.keys(), ...ra.keys()])].sort()
    .filter((k) => k !== key && (rb.get(k) || 0) !== (ra.get(k) || 0)).map((k) => `${k}: ${rb.get(k) || 0} -> ${ra.get(k) || 0} reads`);
  check("other_flags_intact", !drift.length, !drift.length ? "all other flags read as before" : drift.join("; "));

  const fb = fns(bq), fa = fns(aq);
  const changed = [...fb.keys()].filter((i) => fa.has(i) && fb.get(i).h !== fa.get(i).h);
  const deleted = [...fb.keys()].filter((i) => !fa.has(i));
  // a function whose body reappears unchanged under another name was renamed, not deleted
  const afterHashes = new Set([...fa.keys()].filter((i) => !fb.has(i) || fb.get(i).h !== fa.get(i).h).map((i) => fa.get(i).h));
  const renamed = new Set(deleted.filter((i) => afterHashes.has(fb.get(i).h)));
  const outOfScope = [...changed, ...deleted].filter((i) => !allowed.has(i) && !renamed.has(i) && !(fb.get(i).test && allowedTests.has(fb.get(i).file)));
  const renames = renamed.size ? `, ${renamed.size} renamed` : "";
  check("stays_in_scope", !outOfScope.length, !outOfScope.length ? `${changed.length} changed, ${deleted.length - renamed.size} deleted${renames}, all inside the blast radius`
    : `changed outside the flag's blast radius: ${outOfScope.join(", ")}`);

  const added = [...fa.keys()].filter((i) => !fb.has(i));
  check("no_new_functions", !added.length, !added.length ? "nothing added" : `new functions: ${added.join(", ")}`);

  const constParams = aq(`MATCH (p:Param) WHERE p.callsites > 0
    AND (all(k IN p.arg_kinds WHERE k = 'lit:true') OR all(k IN p.arg_kinds WHERE k = 'lit:false'))
    RETURN p.fn AS fn, p.name AS name, p.arg_kinds[0] AS value`);
  check("no_constant_params", !constParams.length, !constParams.length ? "no parameter is always passed the same literal"
    : constParams.map((c) => `${last(c.fn)}(${c.name}) is always ${c.value.slice(4)}`).join("; "));

  // constant conditions the change introduced in the files the plan touches (pre-existing ones are not the cleanup's)
  const touched = [...new Set((p.steps || []).filter((s) => s.file).map((s) => s.file))].sort();
  const constLines = (q) => new Map(q("UNWIND $files AS p MATCH (f:File {path: p}) RETURN f.path AS path, f.const_lines AS lines", { files: touched })
    .map((r) => [r.path, r.lines || []]));
  const cbl = constLines(bq), cal = constLines(aq);
  const hits = [];
  for (const f of touched) {
    const left = new Map();
    for (const l of cbl.get(f) || []) left.set(l, (left.get(l) || 0) + 1);
    const fresh = [];
    for (const l of cal.get(f) || []) { if (left.get(l)) left.set(l, left.get(l) - 1); else fresh.push(l); }
    for (const l of fresh.sort()) hits.push(`${f}: ${l}`);
  }
  check("no_constant_branches", !hits.length, !hits.length ? "no constant conditions left" : hits.join("; "));

  const cb = prodCallers(bq), ca = prodCallers(aq);
  const newOrphans = [...fa.keys()].filter((i) => !fa.get(i).test && (cb.get(i) || 0) > 0 && !(ca.get(i) || 0));
  check("no_new_orphans", !newOrphans.length, !newOrphans.length ? "every remaining function still has its callers" : `lost all callers but still present: ${newOrphans.join(", ")}`);

  const lb = localUses(bq), la = localUses(aq);
  const unused = [...la].filter(([k, n]) => n === 0 && (lb.get(k) || 0) > 0).map(([k]) => { const [fid, name] = k.split("\0"); return `${last(fid)}.${name}`; });
  check("no_unused_locals", !unused.length, !unused.length ? "no variable left without a use" : `declared but no longer used: ${unused.join(", ")}`);

  const still = (p.orphans || []).filter((o) => fa.has(o));
  check("planned_deletions", !still.length, !still.length ? "all planned deletions done" : `expected to be deleted: ${still.join(", ")}`, "warn");

  return { flag: key, value: p.value ?? null, plan: p, passed: checks.every((c) => c.ok || c.severity === "warn"), checks };
}
