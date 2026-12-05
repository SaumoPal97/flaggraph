// Setup: 1. repository (GitHub URL, local folder or example) -> 2. flag tool (auto-detected SDK, flag-reading
// functions, flag state) -> 3. coding agent (Claude Code plugin / project setup / GitHub Action / other MCP clients).
import { convertExport, PROVIDERS } from "../engine/detect.js";
import { fetchRepo, parseRepo } from "../engine/github.js";
import { DEFAULT_ACCESSORS, SKIP_DIRS } from "../engine/indexer.js";
import { analyse, inspectSources } from "../engine/pipeline.js";
import { S } from "./state.js";
import { $, $$, bindCopies, codeBlock, esc, ms, num, toast } from "./ui.js";
import { activateAnalysis, EXAMPLES, loadExample } from "./workspace.js";

const SITE = "https://saumopal97.github.io/flaggraph";
const PKG = "git+https://github.com/SaumoPal97/flaggraph";
const STAGES = [
  ["fetch", "Download source files", "GitHub → this tab"],
  ["engines", "Load engines", "tree-sitter + Relate, WebAssembly"],
  ["parse", "Parse and index", "tree-sitter (WASM)"],
  ["write", "Build the graph", "Relate (WASM)"],
  ["analyse", "Plan every flag", "Cypher in Relate"],
];
const ui = { agentTab: "any", sourceTab: "github", progress: null, error: null };

const view = () => $("#view");

export function renderSetup() {
  const sess = S.session;
  view().innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Set up</h1>
      <p>Point FlagGraph at a repository, tell it how your flags work, and connect your coding agent. Analysis runs in this tab: files go from GitHub (or your disk) straight into tree-sitter and <a href="#/relate">Relate</a>, compiled to WebAssembly.</p></div></div>
    ${step(1, "Repository", sess ? `${esc(sess.source.label)} · ${num(sess.files.length)} files` : "Where is the code?", repoSection())}
    ${step(2, "Flag tool", sess ? flagSummary(sess) : "Analyse a repository first; SDK and flag functions are detected automatically.", sess ? flagSection(sess) : "", !sess)}
    ${step(3, "Coding agent", "Optional: let any MCP-capable agent do the edits on your machine.", agentSection())}
  </div>`;
  bindRepo();
  if (sess) bindFlags(sess);
  bindAgents();
  bindCopies(view());
  if (ui.progress) drawProgress();
}

const step = (n, title, sub, body, disabled = false) => `<section class="card setup-step ${disabled ? "disabled" : ""}">
  <div class="card-head"><span class="step-n">${n}</span><div><h2>${title}</h2><div class="sub">${sub}</div></div></div>
  ${body ? `<div class="card-body">${body}</div>` : ""}</section>`;

// ---------------------------------------------------------------- 1. repository
function repoSection() {
  const tabs = [["github", "GitHub URL"], ["folder", "Local folder"], ["examples", "Examples"]];
  return `<div class="seg tabs-seg">${tabs.map(([id, l]) => `<button data-src="${id}" class="${ui.sourceTab === id ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="src-pane" data-pane="github" ${ui.sourceTab === "github" ? "" : "hidden"}>
      <form id="gh-form" class="row-form">
        <input id="gh-url" class="grow" placeholder="github.com/owner/repo  or  https://github.com/owner/repo/tree/main/src" value="${esc(sessionStorage.getItem("fg.url") || "")}" autocomplete="off">
        <button class="btn primary" type="submit">Analyze</button>
      </form>
      <details class="advanced"><summary>Advanced</summary>
        <div class="adv-grid">
          <label>Folders to index <input id="gh-include" placeholder="frontend/src, packages/web (default: all)"></label>
          <label>Branch or tag <input id="gh-ref" placeholder="default branch"></label>
          <label>Max files <input id="gh-max" type="number" value="6000" min="50" step="50"></label>
          <label>GitHub token (optional) <input id="gh-token" type="password" placeholder="for private repos or rate limits" value="${esc(sessionStorage.getItem("fg.token") || "")}"></label>
        </div>
        <p class="muted small">The token stays in this tab (session storage) and is only sent to api.github.com and raw.githubusercontent.com.</p>
      </details>
      <div class="hint-box"><b>Shortcut:</b> put our address in front of any GitHub URL:
        <code>${SITE.replace("https://", "")}/github.com/owner/repo</code></div>
    </div>
    <div class="src-pane" data-pane="folder" ${ui.sourceTab === "folder" ? "" : "hidden"}>
      <label class="dropzone"><input id="folder" type="file" webkitdirectory multiple hidden>
        <b>Choose a folder</b><span>Your browser reads the TypeScript files locally. Nothing is uploaded anywhere.</span></label>
    </div>
    <div class="src-pane" data-pane="examples" ${ui.sourceTab === "examples" ? "" : "hidden"}>
      <div class="example-grid">
        <button class="example" data-gh="github.com/SaumoPal97/flaggraph/tree/main/examples/acme-shop"><b>acme-shop, live from GitHub</b><span>The demo repo, fetched and analysed in this tab (15 files).</span></button>
        <button class="example" data-gh="github.com/Unleash/unleash/tree/main/frontend/src" data-acc="useUiFlag"><b>Unleash frontend, live</b><span>4,800+ files fetched from GitHub; about a minute.</span></button>
        ${Object.entries(EXAMPLES).map(([id, e]) => `<button class="example" data-ex="${id}"><b>${esc(e.label)}, snapshot</b><span>Prebuilt graph, loads instantly.</span></button>`).join("")}
      </div>
    </div>
    <div id="progress"></div>`;
}

function bindRepo() {
  for (const b of $$("[data-src]")) b.onclick = () => { ui.sourceTab = b.dataset.src; renderSetup(); };
  $("#gh-form").onsubmit = (e) => {
    e.preventDefault();
    const include = $("#gh-include").value.split(",").map((s) => s.trim()).filter(Boolean);
    analyseGitHub($("#gh-url").value, { include, ref: $("#gh-ref").value.trim(), token: $("#gh-token").value.trim(), maxFiles: Number($("#gh-max").value) || 6000 });
  };
  $("#folder").onchange = (e) => analyseFolder([...e.target.files]);
  for (const b of $$("[data-gh]")) b.onclick = () => analyseGitHub(b.dataset.gh, { extraAccessors: b.dataset.acc ? [b.dataset.acc] : [] });
  for (const b of $$("[data-ex]")) {
    b.onclick = async () => {
      await loadExample(b.dataset.ex);
      S.session = null;
      location.hash = "#/overview";
    };
  }
}

export async function analyseGitHub(input, { include = [], ref = "", token = "", maxFiles = 6000, extraAccessors = [], thenOpen = false } = {}) {
  const parsed = parseRepo(input);
  if (!parsed) { toast("That does not look like a GitHub repository URL"); return; }
  if (ref) parsed.ref = ref;
  sessionStorage.setItem("fg.url", input);
  if ($("#gh-url")) $("#gh-url").value = input;
  if (token) sessionStorage.setItem("fg.token", token);
  startProgress();
  try {
    const t0 = performance.now();
    const got = await fetchRepo(parsed, { include, token, maxFiles, onProgress: progress("fetch") });
    if (!got.files.length) throw new Error("No TypeScript (.ts / .tsx) files found there. Check the folder or branch.");
    const label = `${parsed.owner}/${parsed.repo}${parsed.path ? `/${parsed.path}` : ""}`;
    const share = `github.com/${parsed.owner}/${parsed.repo}${parsed.path || parsed.ref ? `/tree/${got.ref}${parsed.path ? `/${parsed.path}` : ""}` : ""}`;
    const source = { kind: "github", label, share, url: `https://github.com/${parsed.owner}/${parsed.repo}${parsed.path ? `/tree/${got.ref}/${parsed.path}` : ""}`,
      sha: got.sha, ref: got.ref, total: got.total, skipped: got.skipped };
    finish("fetch", performance.now() - t0, `${num(got.files.length)} files`);
    await newSession(source, got.files, got.extras, extraAccessors);
    if (thenOpen) location.hash = typeof thenOpen === "string" ? thenOpen : "#/overview";
  } catch (e) {
    fail(e);
  }
}

async function analyseFolder(fileList) {
  startProgress();
  try {
    const t0 = performance.now();
    const strip = (p) => p.split("/").slice(1).join("/");
    const skip = (p) => p.split("/").some((s) => SKIP_DIRS.has(s));
    const want = new Set(["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS", "flags.json", ".flaggraph.toml"]);
    const files = [];
    const extras = {};
    const root = fileList[0]?.webkitRelativePath.split("/")[0] || "folder";
    for (const f of fileList) {
      const p = strip(f.webkitRelativePath);
      if (skip(p)) continue;
      if (/\.(ts|tsx)$/.test(p) && !p.endsWith(".d.ts")) files.push({ path: p, text: await f.text() });
      else if (want.has(p) || (/(^|\/)package\.json$/.test(p) && p.split("/").length <= 3)) extras[p] = await f.text();
    }
    if (!files.length) throw new Error("No TypeScript (.ts / .tsx) files in that folder.");
    finish("fetch", performance.now() - t0, `${num(files.length)} files read locally`);
    await newSession({ kind: "folder", label: root, url: null }, files, extras, []);
  } catch (e) {
    fail(e);
  }
}

async function newSession(source, files, extras, extraAccessors) {
  const inspection = inspectSources(files, extras);
  const accessors = new Set([...(inspection.toml.accessors || []), ...extraAccessors,
    ...inspection.suggestions.filter((s) => s.suggested).map((s) => s.name)]);
  S.session = {
    source, files, extras, inspection, accessors,
    provider: inspection.sdks[0]?.id || "auto",
    flagSource: inspection.repoFlags ? "repo" : "code-only",
    upload: null, environment: "production", timings: { fetch: ui.progress?.fetch?.ms },
  };
  await runAnalysis();
}

async function runAnalysis() {
  const sess = S.session;
  if (!ui.progress) startProgress(true);
  const flagsData = sess.flagSource === "repo" ? JSON.parse(sess.inspection.repoFlags)
    : sess.flagSource === "upload" && sess.upload ? sess.upload.data : null;
  if (!flagsData) sess.flagSource = "code-only";
  const owners = sess.extras["CODEOWNERS"] || sess.extras[".github/CODEOWNERS"] || sess.extras["docs/CODEOWNERS"] || "";
  try {
    const result = await analyse(sess.files, {
      flagsData, codeowners: owners, accessors: [...DEFAULT_ACCESSORS, ...sess.accessors],
      onProgress: ({ stage, message }) => { current(stage, message); },
    });
    for (const [k, v] of Object.entries(result.timings)) finish(k, v);
    sess.timings = { ...sess.timings, ...result.timings };
    activateAnalysis(sess, result);
    ui.progress.done = true;
    renderSetup();
    $("#progress")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (e) {
    fail(e);
  }
}

// progress panel
function startProgress(keepFetch = false) {
  const fetchStage = keepFetch && ui.progress?.fetch;
  ui.progress = { current: null, message: "", done: false, ...(fetchStage ? { fetch: fetchStage } : {}) };
  ui.error = null;
  drawProgress();
}
const progress = (stage) => ({ message }) => current(stage, message);
function current(stage, message) { ui.progress.current = stage; ui.progress.message = message; drawProgress(); }
function finish(stage, msv, detail) { ui.progress[stage] = { ms: msv, detail }; drawProgress(); }
function fail(e) { ui.error = e.message; drawProgress(); console.error(e); }

function drawProgress() {
  const el = $("#progress");
  if (!el || !ui.progress) return;
  const p = ui.progress;
  const total = STAGES.reduce((a, [k]) => a + (p[k]?.ms || 0), 0);
  el.innerHTML = `<div class="progress">${STAGES.map(([k, title, engine]) => {
    const done = p[k], active = !done && p.current === k && !ui.error;
    return `<div class="pstep ${done ? "done" : active ? "active" : ""}">
      <span class="pdot">${done ? "✓" : active ? '<span class="spinner small"></span>' : ""}</span>
      <span class="ptitle">${title}<span class="muted"> · ${engine}</span></span>
      <span class="ptime">${done ? `${ms(done.ms)}${done.detail ? ` · ${esc(done.detail)}` : ""}` : active ? esc(p.message) : ""}</span></div>`;
  }).join("")}
  ${ui.error ? `<div class="err">${esc(ui.error)}</div>` : ""}
  ${p.done ? `<div class="pdone"><span>Done in ${ms(total)}. ${num(S.flags.filter((f) => f.reads > 0).length)} flags found in code.</span><a class="btn primary" href="#/overview">Open overview →</a></div>` : ""}</div>`;
}

// ---------------------------------------------------------------- 2. flag tool
function flagSummary(sess) {
  const p = PROVIDERS[sess.provider];
  return `${p ? p.name : "SDK not detected"} · ${sess.flagSource === "code-only" ? "code only (what-if plans)" : sess.flagSource === "repo" ? "flags.json from the repository" : `export: ${esc(sess.upload?.name || "")}`}`;
}

function flagSection(sess) {
  const ins = sess.inspection;
  const builtIn = Object.entries(ins.counts).filter(([, n]) => n > 0);
  const prov = PROVIDERS[sess.provider];
  return `<div class="setup-grid">
    <div>
      <h3>SDK</h3>
      <div class="detect">${ins.sdks.length ? ins.sdks.map((s) => `<span class="tag info">Detected ${esc(s.name)}</span><span class="muted small">${esc(s.evidence[0])}</span>`).join("<br>")
        : `<span class="muted">No flag SDK package found. In-house wrappers are detected below.</span>`}</div>
      <select id="provider">${[["auto", "Auto-detect"], ...Object.entries(PROVIDERS).map(([id, p]) => [id, p.name]), ["custom", "In-house / other"]]
        .map(([id, n]) => `<option value="${id}" ${sess.provider === id ? "selected" : ""}>${n}</option>`).join("")}</select>
      <h3>Functions that read flags</h3>
      <p class="muted small">Calls like <code>name("flag-key")</code>. Built-in SDK functions are always on.</p>
      <table class="mini"><tbody>
        ${builtIn.map(([n, c]) => `<tr><td><code>${esc(n)}</code></td><td class="num">${c} calls</td><td><span class="tag">built-in</span></td></tr>`).join("")}
        ${ins.suggestions.map((s) => `<tr><td><label><input type="checkbox" data-acc="${esc(s.name)}" ${sess.accessors.has(s.name) ? "checked" : ""}> <code>${esc(s.name)}</code></label></td>
          <td class="num">${s.calls} calls</td><td class="muted small">e.g. ${s.keys.map((k) => `<code>${esc(k)}</code>`).join(", ")}</td></tr>`).join("")}
        ${[...sess.accessors].filter((a) => !ins.suggestions.some((s) => s.name === a)).map((a) => `<tr><td><label><input type="checkbox" data-acc="${esc(a)}" checked> <code>${esc(a)}</code></label></td><td></td><td><span class="tag">custom</span></td></tr>`).join("")}
      </tbody></table>
      <form id="acc-form" class="row-form"><input id="acc-new" class="grow" placeholder="add a function name, e.g. useMyFlag"><button class="btn">Add</button></form>
    </div>
    <div>
      <h3>Flag state</h3>
      <p class="muted small">To rank stale flags FlagGraph needs, per flag: is it on, which value does everyone get, and since when.</p>
      <label class="radio-card ${sess.flagSource === "code-only" ? "on" : ""}"><input type="radio" name="fs" value="code-only" ${sess.flagSource === "code-only" ? "checked" : ""}>
        <b>Code only</b><span>No export. Open any flag and plan its retirement at true or false.</span></label>
      ${ins.repoFlags ? `<label class="radio-card ${sess.flagSource === "repo" ? "on" : ""}"><input type="radio" name="fs" value="repo" ${sess.flagSource === "repo" ? "checked" : ""}>
        <b>flags.json in the repository</b><span>Found and used automatically.</span></label>` : ""}
      <label class="radio-card ${sess.flagSource === "upload" ? "on" : ""}"><input type="radio" name="fs" value="upload" ${sess.flagSource === "upload" ? "checked" : ""}>
        <b>Upload an export</b><span>LaunchDarkly, GrowthBook, Unleash, Grafana's toggle registry or FlagGraph JSON; the format is detected. Read in this tab only.</span>
        <input id="upload" type="file" accept=".json,application/json">
        ${sess.upload ? `<span class="tag info">${esc(sess.upload.format)}: ${num(sess.upload.data.flags.length)} flags</span>` : ""}
        <span class="env">Environment <input id="env" value="${esc(sess.environment)}"></span></label>
      ${prov?.export ? `<p class="small">Export from ${esc(prov.name)}:</p>${codeBlock(prov.export, "Export command")}` : prov ? `<p class="muted small">${esc(prov.name)} has no bulk export FlagGraph reads yet: use code-only, or write <a href="https://github.com/SaumoPal97/flaggraph/blob/main/examples/acme-shop/flags.json" target="_blank" rel="noopener">flags.json</a>.</p>` : ""}
    </div>
  </div>
  <div class="actions-row"><button class="btn primary" id="reanalyse">Re-analyze with these settings</button><span class="muted small">Uses the files already downloaded.</span></div>`;
}

function bindFlags(sess) {
  $("#provider").onchange = (e) => {
    sess.provider = e.target.value;
    const p = PROVIDERS[sess.provider];
    if (p) for (const a of p.accessors) if (!DEFAULT_ACCESSORS.includes(a)) sess.accessors.add(a);
    renderSetup();
  };
  for (const cb of $$("[data-acc]")) cb.onchange = () => { cb.checked ? sess.accessors.add(cb.dataset.acc) : sess.accessors.delete(cb.dataset.acc); };
  $("#acc-form").onsubmit = (e) => {
    e.preventDefault();
    const v = $("#acc-new").value.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(v)) { sess.accessors.add(v); renderSetup(); }
  };
  for (const r of $$("input[name=fs]")) r.onchange = () => { sess.flagSource = r.value; renderSetup(); };
  $("#env").onchange = (e) => { sess.environment = e.target.value.trim() || "production"; };
  $("#upload").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const { format, data } = convertExport(JSON.parse(await file.text()), sess.environment);
      sess.upload = { name: file.name, format, data };
      sess.flagSource = "upload";
      renderSetup();
    } catch (err) {
      toast(err.message);
    }
  };
  $("#reanalyse").onclick = () => { ui.progress = { fetch: ui.progress?.fetch }; startProgress(true); runAnalysis(); };
}

// ---------------------------------------------------------------- 3. coding agent
function agentSection() {
  const repoPath = "/path/to/your/repo";
  const server = (args) => ({ command: "flaggraph", args });
  const tabs = {
    any: ["Any MCP client", `<p>FlagGraph speaks <a href="https://modelcontextprotocol.io" target="_blank" rel="noopener">MCP</a>, so any agent that supports MCP servers can use it: install the CLI, then register this server. The server sends its own workflow instructions (plan, check callers, edit, verify) to whichever client connects.</p>
      ${codeBlock(`pip install "${PKG}"`, "Install command")}
      ${codeBlock(JSON.stringify({ mcpServers: { flaggraph: server(["--repo", repoPath, "mcp"]) } }, null, 2), "MCP server config")}
      <p class="small">Tools: <code>stale_flags</code>, <code>cleanup_plan</code>, <code>function_context</code>, <code>verify_cleanup</code>, <code>graph_query</code>.</p>`],
    detect: ["Auto-detect", `<p><code>flaggraph setup</code> finds the agents on your machine and registers FlagGraph with each: Cursor, VS Code, Claude Code in the project; Codex, Windsurf and Claude Desktop (global configs) when you name them.</p>
      ${codeBlock(`pip install "${PKG}"\ncd ${repoPath}\nflaggraph setup            # detected project-level agents\nflaggraph setup codex      # or: windsurf, claude-desktop, cursor, vscode, claude-code\nflaggraph index`, "Setup commands")}`],
    cursor: ["Cursor", `<p><code>flaggraph setup cursor</code> writes <code>.cursor/mcp.json</code>:</p>${codeBlock(JSON.stringify({ mcpServers: { flaggraph: server(["--repo", ".", "mcp"]) } }, null, 2), "Cursor config")}`],
    vscode: ["VS Code / Copilot", `<p><code>flaggraph setup vscode</code> writes <code>.vscode/mcp.json</code> for Copilot agent mode:</p>${codeBlock(JSON.stringify({ servers: { flaggraph: { type: "stdio", ...server(["--repo", "${workspaceFolder}", "mcp"]) } } }, null, 2), "VS Code config")}`],
    codex: ["Codex CLI", `<p><code>flaggraph setup codex</code> adds this to <code>~/.codex/config.toml</code>:</p>${codeBlock(`[mcp_servers.flaggraph]\ncommand = "flaggraph"\nargs = ["--repo", "${repoPath}", "mcp"]`, "Codex config")}`],
    claude: ["Claude Code", `<p>As a plugin (needs <a href="https://docs.astral.sh/uv/" target="_blank" rel="noopener">uv</a>), or with <code>flaggraph setup claude-code</code>, which also adds a <code>flag-cleanup</code> skill:</p>${codeBlock("/plugin install flaggraph --marketplace SaumoPal97/flaggraph", "Plugin command")}`],
    ci: ["Scheduled cleanup (CI)", `<p>Uber-style continuous cleanup: every week, pick the stale flag with the most dead code, let an agent remove it, run <code>flaggraph verify</code>, and open a pull request for the owning team. FlagGraph's steps need no LLM; the editing step is whichever agent you use in CI. The generated example uses <code>anthropics/claude-code-action</code>; swap that one step for another agent's action.</p>
      ${codeBlock("flaggraph setup claude-code --github-action", "Command")}`],
    none: ["No agent", `<p>No install at all: open a flag and press <b>Copy plan</b> or <b>Copy agent prompt</b>, then follow it by hand or paste it into any assistant. Every step names the file and line.</p>`],
  };
  if (!tabs[ui.agentTab]) ui.agentTab = "any";
  return `<div class="agent-note"><b>Where things run.</b> Analysis and plans run here in your browser, with no LLM involved. Edits happen on your machine: your agent connects to the <code>flaggraph</code> CLI's MCP server there, which uses the same Relate engine (as a Python library) and verifies each edit deterministically.</div>
    <div class="seg tabs-seg">${Object.entries(tabs).map(([id, [l]]) => `<button data-agent="${id}" class="${ui.agentTab === id ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="agent-pane">${tabs[ui.agentTab][1]}</div>`;
}

function bindAgents() {
  for (const b of $$("[data-agent]")) b.onclick = () => { ui.agentTab = b.dataset.agent; renderSetup(); };
}
