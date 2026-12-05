// FlagGraph web app: routing and boot. The analysis engine lives in engine/ (tree-sitter + Relate, both WebAssembly).
import { renderRelate } from "./lib/relate.js";
import { renderVerify } from "./lib/verifypr.js";
import { analyseGitHub, renderSetup } from "./lib/setup.js";
import { S } from "./lib/state.js";
import { $, $$, esc } from "./lib/ui.js";
import { renderFlag, renderFlags, renderOverview, renderQuery } from "./lib/views.js";
import { EXAMPLES, loadExample, refreshEngine, setEngine } from "./lib/workspace.js";

const view = $("#view");

function route() {
  const [, page = "overview", arg, tab, extra] = location.hash.split("/");
  for (const a of $$("[data-nav]")) a.classList.toggle("active", a.dataset.nav === (page === "flag" ? "flags" : page));
  try {
    if (page === "setup") renderSetup();
    else if (page === "verify") renderVerify();
    else if (!S.store) return;
    else if (page === "flags") renderFlags();
    else if (page === "flag" && arg) renderFlag(decodeURIComponent(arg), tab || "plan", extra);
    else if (page === "query") {
      const pending = sessionStorage.getItem("fg.query");
      sessionStorage.removeItem("fg.query");
      renderQuery(pending);
    } else if (page === "relate") renderRelate();
    else renderOverview();
  } catch (e) {
    view.innerHTML = `<div class="page"><div class="card"><div class="err">${esc(e.message)}</div></div></div>`;
    console.error(e);
  }
  refreshEngine();
  view.focus({ preventScroll: true });
}

async function boot() {
  const params = new URLSearchParams(location.search);
  $("#dataset").onchange = async (e) => {
    if (e.target.value === "__new") { location.hash = "#/setup"; e.target.value = S.ws?.id || "acme-shop"; return; }
    if (EXAMPLES[e.target.value]) await loadExample(e.target.value);
    location.hash = "#/overview";
    route();
  };
  window.addEventListener("hashchange", route);

  const repo = params.get("repo");
  if (repo) {
    // .../flaggraph/github.com/owner/repo (via 404.html) or ?repo=github.com/owner/repo
    // a shared link may point past the overview: .../github.com/o/r#/flag/some-flag/flow
    const target = /^#\/(flag|flags|query|relate)\b/.test(location.hash) ? location.hash : "#/overview";
    history.replaceState(null, "", location.pathname + "#/setup");
    route();
    await analyseGitHub(repo, { thenOpen: target, extraAccessors: (params.get("accessor") || "").split(",").filter(Boolean) });
    return;
  }
  await loadExample(params.get("ws") || localStorage.getItem("flaggraph.ws") || "acme-shop");
  route();
}

boot().catch((e) => {
  setEngine("error", "Relate failed to load");
  view.innerHTML = `<div class="page"><div class="card"><div class="err">${esc(e.message)}</div></div></div>`;
  console.error(e);
});
