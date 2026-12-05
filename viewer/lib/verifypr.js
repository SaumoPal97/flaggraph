// Verify a pull request in the browser: base graph vs head graph, both built in Relate (WASM), nine checks.
import { fetchPR, parsePR } from "../engine/github.js";
import { DEFAULT_ACCESSORS } from "../engine/indexer.js";
import { analyse, inspectSources } from "../engine/pipeline.js";
import { verify } from "../engine/verify.js";
import { S } from "./state.js";
import { $, $$, esc, md, ms, num, toast } from "./ui.js";
import { activateAnalysis } from "./workspace.js";

const EXAMPLES = [
  ["github.com/Unleash/unleash/pull/11686", "Unleash #11686", "removes inlineFavoriteInNameColumn; 95 lines deleted"],
  ["github.com/Unleash/unleash/pull/11739", "Unleash #11739", "an AI-written cleanup of strategyFormConsolidation; 2,419 lines deleted"],
  ["github.com/Unleash/unleash/pull/11852", "Unleash #11852", "cleans up filterFavorites"],
];
const STAGES = [["pr", "Read the pull request", "GitHub API"], ["files", "Download the base branch", "GitHub → this tab"],
  ["head", "Apply the PR's changes", "only the changed files"], ["graphs", "Build both graphs", "tree-sitter + Relate (WASM)"],
  ["check", "Check the cleanup", "nine Cypher checks, no LLM"]];
const ui = { progress: null, error: null, result: null };

export function renderVerify() {
  $("#view").innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Verify a pull request</h1>
      <p>Paste a pull request that removes a feature flag. FlagGraph downloads the base branch and the files the PR changed, builds both graphs in <a href="#/relate">Relate</a> in this tab, works out which flag was removed, and runs the same nine checks as <code>flaggraph verify</code>. No LLM, and nothing leaves your browser.</p></div></div>
    <section class="card"><div class="card-body">
      <form id="pr-form" class="row-form"><input id="pr-url" class="grow" placeholder="github.com/owner/repo/pull/123" value="${esc(sessionStorage.getItem("fg.pr") || "")}" autocomplete="off">
        <button class="btn primary" type="submit">Verify</button></form>
      <details class="advanced"><summary>Advanced</summary><div class="adv-grid">
        <label>Folder to index <input id="pr-folder" placeholder="auto: where the PR's .ts files are"></label>
        <label>Flag <input id="pr-flag" placeholder="auto: the flag the PR stops reading"></label>
        <label>Retired at <select id="pr-assume"><option value="">auto: whichever matches the PR</option><option value="true">true</option><option value="false">false</option></select></label>
        <label>GitHub token (optional) <input id="pr-token" type="password" value="${esc(sessionStorage.getItem("fg.token") || "")}"></label>
      </div></details>
      <div class="example-grid" style="margin-top:12px">${EXAMPLES.map(([u, t, d]) => `<button class="example" data-pr="${u}"><b>${esc(t)}</b><span>${esc(d)}</span></button>`).join("")}</div>
      <div id="pr-progress"></div>
    </div></section>
    <div id="pr-result"></div></div>`;
  $("#pr-form").onsubmit = (e) => { e.preventDefault(); run($("#pr-url").value); };
  for (const b of $$("[data-pr]")) b.onclick = () => { $("#pr-url").value = b.dataset.pr; run(b.dataset.pr); };
  drawProgress();
  if (ui.result) drawResult();
}

async function run(input) {
  const ref = parsePR(input);
  if (!ref) { toast("That does not look like a pull request URL"); return; }
  sessionStorage.setItem("fg.pr", input);
  const token = $("#pr-token").value.trim();
  if (token) sessionStorage.setItem("fg.token", token);
  const folder = $("#pr-folder").value.trim() || null;
  const flagWanted = $("#pr-flag").value.trim();
  const assumeSel = $("#pr-assume").value;
  ui.progress = { current: "pr", message: "" };
  ui.error = null;
  ui.result = null;
  $("#pr-result").innerHTML = "";
  drawProgress();
  const lap = (k, t0, detail) => { ui.progress[k] = { ms: performance.now() - t0, detail }; drawProgress(); };
  try {
    let t0 = performance.now();
    const got = await fetchPR(ref, {
      folder, token,
      onProgress: ({ stage, message }) => {
        const k = stage === "tree" || stage === "files" ? "files" : stage;
        if (k === "files" && !ui.progress.pr) lap("pr", t0);
        ui.progress.current = k;
        ui.progress.message = message;
        drawProgress();
      },
    });
    lap("files", t0, `${num(got.base.files.length)} files in ${got.folder || "the repo"}`);
    lap("head", performance.now(), `${got.touched.length} TypeScript files changed`);

    t0 = performance.now();
    ui.progress.current = "graphs";
    drawProgress();
    const ins = inspectSources(got.base.files, got.base.extras);
    const accessors = [...DEFAULT_ACCESSORS, ...(ins.toml.accessors || []), ...ins.suggestions.filter((s) => s.suggested).map((s) => s.name)];
    const flagsData = ins.repoFlags ? JSON.parse(ins.repoFlags) : null;
    const owners = got.base.extras.CODEOWNERS || got.base.extras[".github/CODEOWNERS"] || "";
    const opts = { flagsData, accessors, codeowners: owners, report: false };
    const base = await analyse(got.base.files, opts);
    const head = await analyse(got.head.files, opts);
    lap("graphs", t0, `${num(base.counts.nodes + head.counts.nodes)} nodes`);

    t0 = performance.now();
    ui.progress.current = "check";
    drawProgress();
    const readsOf = (store) => new Map(store.q("MATCH (:Function)-[r:READS_FLAG]->(f:Flag) RETURN f.key AS key, count(r) AS n").map((r) => [r.key, r.n]));
    const rb = readsOf(base.store), rh = readsOf(head.store);
    let keys = flagWanted ? [flagWanted] : [...rb].filter(([k, n]) => n > 0 && !rh.get(k)).sort((a, b) => b[1] - a[1]).map(([k]) => k);
    if (!keys.length) keys = [...rb].filter(([k, n]) => (rh.get(k) || 0) < n).map(([k]) => k);
    if (!keys.length) throw new Error("This pull request does not stop reading any flag FlagGraph knows. Name the flag under Advanced, or check the folder.");
    const afterText = new Map(got.head.files.map((f) => [f.path, f.text]));
    const baseText = new Map(got.base.files.map((f) => [f.path, f.text]));
    const results = keys.slice(0, 3).map((key) => {
      const known = base.flags.find((f) => f.key === key);
      if (assumeSel || (known && ["stale", "missing"].includes(known.status))) {
        const assume = assumeSel ? assumeSel === "true" : null;
        return { ...verify(base.store.q, head.store.q, afterText, key, assume), inferred: false };
      }
      // which retirement did the PR perform? the one whose dead lines the PR actually removed
      const tries = [true, false].map((v) => verify(base.store.q, head.store.q, afterText, key, v));
      const kept = tries.map((r) => deadLinesKept(r.plan, baseText, afterText));
      const score = (r) => r.checks.filter((c) => c.severity === "fail").length * 10 + r.checks.filter((c) => c.severity === "warn").length;
      const pick = kept[0] !== null && kept[1] !== null && kept[0] !== kept[1] ? (kept[1] < kept[0] ? 1 : 0)
        : score(tries[1]) < score(tries[0]) ? 1 : 0;
      return { ...tries[pick], inferred: true };
    });
    lap("check", t0);
    ui.result = { got, results, base, lessReads: keys.length > 0 };
    ui.progress.done = true;
    drawProgress();
    drawResult();
  } catch (e) {
    ui.error = e.message;
    drawProgress();
    console.error(e);
  }
}

/** Share of the plan's dead lines (by content) that are still in the PR's version of each file; null if none. */
function deadLinesKept(p, baseText, headText) {
  let total = 0, kept = 0;
  for (const s of p.steps || []) {
    if (s.dead_start == null || s.dead_end == null || !s.file || !baseText.has(s.file)) continue;
    const head = new Set((headText.get(s.file) || "").split("\n").map((l) => l.trim()));
    for (const l of baseText.get(s.file).split("\n").slice(s.dead_start - 1, s.dead_end)) {
      const t = l.trim();
      if (t.length < 4) continue;
      total++;
      if (head.has(t)) kept++;
    }
  }
  return total ? kept / total : null;
}

function drawProgress() {
  const el = $("#pr-progress");
  if (!el || !ui.progress) return;
  const p = ui.progress;
  el.innerHTML = `<div class="progress">${STAGES.map(([k, title, sub]) => {
    const done = p[k], active = !done && p.current === k && !ui.error;
    return `<div class="pstep ${done ? "done" : active ? "active" : ""}"><span class="pdot">${done ? "✓" : active ? '<span class="spinner small"></span>' : ""}</span>
      <span class="ptitle">${title}<span class="muted"> · ${sub}</span></span>
      <span class="ptime">${done ? `${ms(done.ms)}${done.detail ? ` · ${esc(done.detail)}` : ""}` : active ? esc(p.message || "") : ""}</span></div>`;
  }).join("")}${ui.error ? `<div class="err">${esc(ui.error)}</div>` : ""}</div>`;
}

function drawResult() {
  const { got, results } = ui.result;
  const pr = got.pr;
  const adds = got.changed.reduce((a, c) => a + c.additions, 0), dels = got.changed.reduce((a, c) => a + c.deletions, 0);
  $("#pr-result").innerHTML = `<section class="card" style="margin-top:16px"><div class="card-head">
      <div><h2><a href="${esc(pr.html_url)}" target="_blank" rel="noopener">#${pr.number} ${esc(pr.title)}</a></h2>
      <div class="sub">${esc(pr.user?.login || "")} · ${pr.merged_at ? `merged ${esc(pr.merged_at.slice(0, 10))}` : esc(pr.state)} · ${got.changed.length} files, +${num(adds)} −${num(dels)}</div></div>
      <button class="btn right" id="explore-base">Explore the base in FlagGraph</button></div>
    ${results.map((r) => resultCard(r)).join("")}</section>`;
  $("#explore-base").onclick = () => {
    const src = { kind: "github", label: `${got.pr.base.repo.full_name}@${got.pr.base.sha.slice(0, 7)}${got.folder ? `/${got.folder}` : ""}`, url: got.pr.html_url, sha: got.pr.base.sha };
    activateAnalysis({ source: src, files: got.base.files, flagSource: ui.result.base.flags.some((f) => f.status !== "unknown") ? "export" : "code-only", timings: {} }, ui.result.base);
    location.hash = `#/flag/${encodeURIComponent(results[0].flag)}${results[0].value === null ? "" : `/plan/${results[0].value}`}`;
  };
}

function resultCard(r) {
  const p = r.plan;
  const fails = r.checks.filter((c) => c.severity === "fail").length;
  const expected = (p.orphans || []).length;
  const stillThere = r.checks.find((c) => c.check === "planned_deletions");
  return `<div class="verify-result">
    <div class="verdict ${r.passed ? "pass" : "fail"}">${r.passed ? "PASS" : `${fails} FAIL`}</div>
    <div><div class="mono" style="font-size:15px;font-weight:600">${esc(r.flag)}</div>
      <div class="muted small">retired at <b>${esc(String(r.value))}</b>${r.inferred ? " (inferred: the value whose plan matches the PR)" : ""} ·
      plan: ${num(p.dead_lines || 0)} dead lines, ${expected} function${expected === 1 ? "" : "s"} to delete${stillThere && !stillThere.ok ? ", some still present" : ""}</div></div>
  </div>
  <div class="table-wrap"><table><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody>
    ${r.checks.map((c) => `<tr><td class="mono">${esc(c.check)}</td><td><span class="tag ${c.severity === "ok" ? "ok" : c.severity === "warn" ? "" : "danger"}">${c.severity === "ok" ? "pass" : c.severity}</span></td>
      <td class="small">${md(c.detail.length > 400 ? `${c.detail.slice(0, 400)}…` : c.detail)}</td></tr>`).join("")}
  </tbody></table></div>`;
}
