// Cleanup plans, browser edition: a port of flaggraph/analysis.py. The Cypher is identical; only
// the host language differs. `q(cypher, params)` runs a query against Relate and returns rows.

export const CLEANABLE = new Set(["stale", "missing"]);
const fid = (key) => `flag:${key}`;
const lower = (v) => String(v).toLowerCase();
const last = (s, sep) => s.split(sep).pop();

export function flagOverview(q) {
  return q(`
    MATCH (f:Flag)
    OPTIONAL MATCH (fn:Function)-[r:READS_FLAG]->(f)
    WITH f, count(r) AS reads, collect(DISTINCT fn.file) AS files
    RETURN f.key AS key, f.status AS status, f.served_value AS value, f.rollout_percent AS rollout,
           f.days_unchanged AS days_unchanged, f.in_service AS in_service, f.description AS description,
           reads, files
    ORDER BY key`);
}

function describeSource(q, kind) {
  const neg = kind.endsWith("!") ? "!" : "";
  const src = kind.replace(/!+$/, "");
  if (src === "other") return "a computed value";
  if (src.startsWith("param:")) {
    const r = q("MATCH (p:Param {id: $id}) RETURN p.name AS name, p.fn AS fn", { id: src });
    if (r.length) return `\`${neg}${r[0].name}\` (parameter of ${last(r[0].fn, "::")})`;
  }
  return `\`${neg}${src.split(":").slice(1).join(":")}\``;
}

function valueOf(kind, values) {
  if (kind === "lit:true") return true;
  if (kind === "lit:false") return false;
  const neg = kind.endsWith("!");
  const src = neg ? kind.slice(0, -1) : kind;
  return values.has(src) ? values.get(src) !== neg : null;
}

/** Removal plan for `key`. `assume` plans a retirement at that value before it happens. */
export function plan(q, key, assume = null) {
  const f = q("MATCH (f:Flag {id: $id}) RETURN properties(f) AS f", { id: fid(key) });
  if (!f.length) throw new Error(`unknown flag: ${key}`);
  const flag = { ...f[0].f };
  const out = { flag: key, status: flag.status, value: flag.served_value ?? null, description: flag.description,
    in_service: flag.in_service ?? null, days_unchanged: flag.days_unchanged ?? null, rollout_percent: flag.rollout_percent ?? null };
  if (assume !== null) {
    flag.served_value = assume;
    out.value = assume;
    out.assumed = true;
  }
  if (!CLEANABLE.has(flag.status) && assume === null) {
    out.verdict = {
      active: "keep: the flag still serves different values to different users",
      recent: "wait: rolled out recently, not stale yet",
      unknown: "flag state not provided: choose the value it will be retired at",
    }[flag.status] || "keep";
    out.steps = [];
    return out;
  }

  const v = Boolean(flag.served_value);
  const reads = q(`MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id})
                   RETURN fn.id AS fn, fn.name AS name, fn.file AS file, r.line AS line, r.expr AS expr,
                          r.wrapper AS wrapper
                   ORDER BY file, line, fn`, { id: fid(key) });
  if (!reads.length) {
    Object.assign(out, {
      verdict: "no references in the indexed code",
      steps: [{ kind: "delete_flag", text: `Nothing in the indexed code reads \`${key}\`. If no other service reads it either, delete it from the flag service.` }],
      dead_lines: 0, files: [], owners: [], functions: [], tests: [], blockers: [], chain: [],
    });
    return out;
  }

  // 1. the value-flow subgraph reachable from the flag
  const flows = q(`
    MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x)
    WITH DISTINCT x
    MATCH (x)-[r:FLOWS_TO]->(y)
    RETURN x.id AS s, y.id AS t, labels(y) AS tl, r.neg AS neg, r.line AS line, r.file AS file, r.fn AS fn,
           y.name AS name, y.fn AS param_fn, y.callsites AS callsites, y.test_callsites AS test_callsites,
           y.arg_kinds AS arg_kinds
    ORDER BY s, t, line`, { id: fid(key) });
  const nodes = new Map(flows.map((r) => [r.t, r]));

  // 2. which of them now hold a constant (pinned) value
  const values = new Map([[fid(key), v]]);
  const blockers = new Map();
  for (let changed = true; changed;) {
    changed = false;
    for (const [t, info] of nodes) {
      if (values.has(t)) continue;
      if (info.tl.includes("ConfigField")) {
        const vals = new Set(flows.filter((r) => r.t === t).map((r) => (values.has(r.s) ? values.get(r.s) !== Boolean(r.neg) : null)));
        if (!vals.has(null) && vals.size === 1) { values.set(t, [...vals][0]); changed = true; }
      } else if (info.tl.includes("Param")) {
        const kinds = info.arg_kinds || [];
        if (!kinds.length) { blockers.set(t, ["no production call sites found (exported API?)"]); continue; }
        const vals = kinds.map((k) => valueOf(k, values));
        if (vals.every((x) => x !== null) && new Set(vals).size === 1) {
          values.set(t, vals[0]);
          blockers.delete(t);
          changed = true;
        } else {
          blockers.set(t, kinds.filter((k, i) => vals[i] === null).map((k) => describeSource(q, k)));
        }
      }
    }
  }

  // 3. branches decided by pinned values
  const guards = q(`
    UNWIND $srcs AS sid
    MATCH (s:Entity {id: sid})-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function)
    RETURN sid, g.neg AS neg, b.id AS branch, b.file AS file, b.line AS line, b.kind AS kind,
           b.simple AS simple, b.condition AS condition, b.then_start AS ts, b.then_end AS te,
           b.else_start AS es, b.else_end AS ee, fn.id AS fn, fn.name AS fn_name
    ORDER BY file, line, branch, sid`, { srcs: [...values.keys()] });
  const deadArms = new Set();
  const deadRanges = new Map(); // fn -> [[start, end]]
  const decidedLines = new Set(); // `${fn}|${line}` of conditions that disappear
  const addRange = (fn, a, b) => { if (!deadRanges.has(fn)) deadRanges.set(fn, []); deadRanges.get(fn).push([a, b]); };
  const steps = [];
  let deadLines = 0;
  const touched = new Set();
  for (const r of reads) {
    const text = r.wrapper
      ? `\`${r.name}\` only returns this flag: once its callers are inlined, delete it (or regenerate the file it lives in).`
      : `Replace \`${r.expr}\` with \`${lower(v)}\`.`;
    steps.push({ kind: "inline_flag", file: r.file, line: r.line, fn: r.fn, text });
    touched.add(r.fn);
  }
  for (const [t, info] of nodes) {
    if (values.has(t) || !info.tl.includes("Param")) continue;
    for (const r of flows) {
      if (r.t === t && values.has(r.s)) {
        const val = values.get(r.s) !== Boolean(r.neg);
        steps.push({ kind: "inline_argument", file: r.file, line: r.line, fn: r.fn,
          text: `Pass \`${lower(val)}\` instead of the flag value into \`${info.name}\` of \`${last(info.param_fn, "::")}\` `
            + `(the parameter stays: other callers pass ${(blockers.get(t) || []).join(", ")}).` });
        touched.add(r.fn);
      }
    }
  }
  for (const g of guards) {
    const val = values.get(g.sid) !== Boolean(g.neg);
    touched.add(g.fn);
    if (!g.simple) {
      steps.push({ kind: "simplify_condition", file: g.file, line: g.line, fn: g.fn,
        text: `Condition \`${g.condition}\` in \`${g.fn_name}\` now has a constant part (= ${lower(val)}); simplify the boolean expression.` });
      continue;
    }
    const [live, dead] = val ? ["then", "else"] : ["else", "then"];
    const [ds, de] = dead === "else" ? [g.es, g.ee] : [g.ts, g.te];
    deadArms.add(`${g.branch}:${dead}`);
    decidedLines.add(`${g.fn}|${g.line}`);
    if (ds != null && de != null && (de > ds || ["if", "early_return"].includes(g.kind))) addRange(g.fn, ds, de);
    if (g.es !== null && g.es !== undefined) {
      const n = de && de > ds ? de - ds + 1 : ["if", "early_return"].includes(g.kind) ? 1 : 0;
      deadLines += n;
      const where = n > 1 ? `lines ${ds}-${de}` : n ? `line ${ds}` : "the expression";
      const head = `In \`${g.fn_name}\`, \`${g.condition}\` is always ${lower(val)}: `;
      const body = g.kind === "early_return"
        ? (val ? `the early return always fires, so everything after it is dead: delete ${where} (the function now always takes that exit).`
          : `the early return never fires: delete the \`if\` (${where}).`)
        : `keep the ${live} branch, delete the ${dead} branch (${where}).`;
      steps.push({ kind: "remove_branch", file: g.file, line: g.line, fn: g.fn, dead_start: ds, dead_end: de, text: head + body });
    } else {
      const what = g.kind === "and" ? "`&&` guard" : "`if`";
      const keep = g.kind === "and" ? "drop the condition and keep what it guards" : "drop the `if` and keep its body";
      const step = { kind: "unwrap_branch", file: g.file, line: g.line, fn: g.fn,
        text: `In \`${g.fn_name}\`, \`${g.condition}\` is always ${lower(val)}: ` + (val ? `${keep}.` : `delete the whole ${what} (lines ${g.ts}-${g.te}).`) };
      if (!val && g.ts) Object.assign(step, { dead_start: g.ts, dead_end: g.te });
      steps.push(step);
      if (!val && g.ts) {
        deadArms.add(`${g.branch}:then`);
        deadLines += g.te - g.ts + 1;
        addRange(g.fn, g.ts, g.te);
      }
    }
  }

  // 4. parameters and config fields that can go
  for (const t of values.keys()) {
    const info = nodes.get(t);
    if (!info) continue;
    if (info.tl.includes("Param")) {
      steps.push({ kind: "remove_param", fn: info.param_fn, file: info.param_fn.split("::")[0],
        text: `Remove parameter \`${info.name}\` from \`${last(info.param_fn, "::")}\` and from its ${info.callsites} call site(s): every caller passes the same constant.` });
      touched.add(info.param_fn);
      for (const c of q("MATCH (c:Function)-[:CALLS]->(:Function {id: $fn}) WHERE NOT c.is_test RETURN DISTINCT c.id AS id", { fn: info.param_fn })) touched.add(c.id);
    } else if (info.tl.includes("ConfigField")) {
      const readsF = q("MATCH (fn:Function)-[r:READS_FIELD]->(:ConfigField {id: $id}) RETURN fn.id AS fn, r.line AS line", { id: t });
      const consumed = new Set([...flows.filter((r) => r.s === t).map((r) => `${r.fn}|${r.line}`), ...guards.filter((g) => g.sid === t).map((g) => `${g.fn}|${g.line}`)]);
      const other = readsF.filter((r) => !consumed.has(`${r.fn}|${r.line}`));
      if (other.length) {
        steps.push({ kind: "keep_field", text: `Config field \`${info.name}\` is also read elsewhere (${other.map((o) => `${o.fn}:${o.line}`).join(", ")}); make it a constant instead of deleting it.` });
      } else {
        const src = flows.find((r) => r.t === t);
        steps.push({ kind: "remove_field", file: src.file, line: src.line, fn: src.fn,
          text: `Delete config field \`${info.name}\` (set at ${src.file}:${src.line}) and its type declaration: nothing else reads it.` });
        touched.add(src.fn);
      }
    }
  }

  // 5. functions left with no production callers
  const orphans = [];
  const deadCallers = new Set();
  for (;;) {
    const cands = q(`
      MATCH (d:Function)-[dk:CALLS|REFERENCES]->(g:Function)
      WHERE NOT d.is_test AND (d.id IN $dead_callers OR any(a IN dk.arms WHERE a IN $dead_arms))
      WITH DISTINCT g
      MATCH (c:Function)-[k:CALLS|REFERENCES]->(g)
      WHERE NOT c.is_test
      WITH g, collect({caller: c.id, arms: k.arms}) AS calls
      WHERE all(x IN calls WHERE x.caller IN $dead_callers
                OR any(a IN x.arms WHERE a IN $dead_arms))
      RETURN g.id AS id, g.name AS name, g.file AS file, g.loc AS loc, g.start AS start, g.end AS end
      ORDER BY id`,
    { dead_callers: [...deadCallers], dead_arms: [...deadArms] });
    const fresh = cands.filter((c) => !deadCallers.has(c.id));
    if (!fresh.length) break;
    for (const c of fresh) { deadCallers.add(c.id); orphans.push(c); }
  }
  for (const o of orphans) {
    deadLines += o.loc;
    touched.add(o.id);
    steps.push({ kind: "delete_function", file: o.file, line: o.start, fn: o.id,
      text: `Delete \`${o.name}\` (${o.file}:${o.start}-${o.end}, ${o.loc} lines): its only callers were in the dead branch.` });
  }

  // 6. local variables left without a use (the flag value, or a config object read only for the flag)
  const orphanIds = new Set(orphans.map((o) => o.id));
  const flagLines = new Set(reads.map((r) => `${r.fn}|${r.line}`));
  const consumedReads = new Set([
    ...flows.filter((r) => values.has(r.s) && r.s.startsWith("field:")).map((r) => `${r.fn}|${r.line}`),
    ...guards.filter((g) => g.sid.startsWith("field:")).map((g) => `${g.fn}|${g.line}`),
  ]);
  const fieldObjs = new Set(q(`MATCH (fn:Function)-[r:READS_FIELD]->(f:ConfigField) WHERE f.id IN $fields AND r.obj IS NOT NULL
                               RETURN fn.id AS fn, r.obj AS obj, r.line AS line`, { fields: [...values.keys()].filter((t) => t.startsWith("field:")) })
    .filter((r) => consumedReads.has(`${r.fn}|${r.line}`)).map((r) => `${r.fn}|${r.obj}|${r.line}`));
  const fnLocals = q("UNWIND $fns AS id MATCH (f:Function {id: id}) RETURN f.id AS fn, f.name AS name, f.locals AS locals",
    { fns: [...touched].filter((t) => !orphanIds.has(t)).sort() });
  for (const f of fnLocals) {
    const ranges = deadRanges.get(f.fn) || [];
    for (const enc of f.locals || []) {
      const at = enc.indexOf("@");
      const name = enc.slice(0, at);
      const [declS, useS] = [enc.slice(at + 1, enc.indexOf(":", at)), enc.slice(enc.indexOf(":", at) + 1)];
      const decl = Number(declS);
      const uses = useS ? useS.split(",").map(Number) : [];
      if (!uses.length || ranges.some(([a, b]) => a <= decl && decl <= b)) continue;
      const holdsFlag = flagLines.has(`${f.fn}|${decl}`);
      const gone = (u) => ranges.some(([a, b]) => a <= u && u <= b) || fieldObjs.has(`${f.fn}|${name}|${u}`) || (holdsFlag && decidedLines.has(`${f.fn}|${u}`));
      if (uses.every(gone)) {
        deadLines += 1;
        steps.push({ kind: "remove_local", file: f.fn.split("::")[0], line: decl, fn: f.fn,
          text: `In \`${f.name}\`, \`${name}\` (line ${decl}) has no use left after the steps above: delete its declaration.` });
      }
    }
  }

  // 7. tests that pin the old behaviour
  const tests = q(`
    MATCH (t:File)-[m:MENTIONS_FLAG]->(:Flag {id: $id})
    RETURN DISTINCT t.path AS file, 'sets the flag' AS why, m.line AS line
    UNION
    MATCH (t:File)-[:DEFINES]->(:Function)-[k:CALLS]->(g:Function)
    WHERE t.is_test AND g.id IN $orphans
    RETURN DISTINCT t.path AS file, 'calls deleted function ' + g.name AS why, k.line AS line`,
  { id: fid(key), orphans: orphans.map((o) => o.id) });
  const byFile = new Map();
  for (const t of tests) { if (!byFile.has(t.file)) byFile.set(t.file, []); byFile.get(t.file).push(t); }
  for (const [file, ts] of [...byFile].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const lines = [...new Set(ts.map((t) => t.line))].sort((a, b) => a - b);
    const whys = [...new Set(ts.map((t) => t.why))].sort();
    steps.push({ kind: "update_test", file, line: lines[0],
      text: `${file} (${whys.join("; ")} at line ${lines.join(", ")}): delete the cases for the ${v ? "off" : "on"} path, keep the ${v ? "on" : "off"} path.` });
  }
  if (flag.in_service) steps.push({ kind: "delete_flag", text: `After merge, delete \`${key}\` from the flag service.` });
  else if (flag.status === "missing") steps.unshift({ kind: "note", text: `\`${key}\` is missing from the flag service, so code always gets its fallback \`${lower(v)}\`.` });
  else steps.push({ kind: "delete_flag", text: `After merge, delete \`${key}\` from your flag service.` });

  const files = [...new Set(steps.filter((s) => s.file).map((s) => s.file))].sort();
  const owners = q("UNWIND $files AS p MATCH (:File {path: p})-[:OWNED_BY]->(t:Team) RETURN DISTINCT t.name AS team ORDER BY team", { files });
  const chain = q(`
    MATCH p = (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function)
    RETURN [n IN nodes(p) | coalesce(n.name, n.key, n.id)] AS path,
           [n IN nodes(p) | labels(n)] AS kinds`, { id: fid(key) });
  return Object.assign(out, {
    verdict: "clean up", value: v, dead_lines: deadLines, steps, files, owners: owners.map((o) => o.team),
    functions: [...touched].sort(), tests: [...new Set(tests.map((t) => t.file))].sort(),
    blockers: [...blockers].map(([param, other]) => ({ param, other_sources: other })),
    chain: chain.map((c) => ({ path: c.path, kinds: c.kinds.map((ks) => ks.find((k) => k !== "Entity")) })),
    orphans: orphans.map((o) => o.id),
  });
}

export function staleReport(q) {
  const report = [];
  for (const f of flagOverview(q)) {
    if (!CLEANABLE.has(f.status)) continue;
    const p = plan(q, f.key);
    report.push({ key: f.key, status: f.status, value: f.value, days_unchanged: f.days_unchanged, dead_lines: p.dead_lines || 0,
      files: (p.files || []).length, steps: (p.steps || []).length, owners: p.owners || [], verdict: p.verdict, blocked: (p.blockers || []).length > 0 });
  }
  return report.sort((a, b) => b.dead_lines - a.dead_lines || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
