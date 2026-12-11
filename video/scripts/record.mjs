// Real screen recordings of the FlagGraph web app, driven by Playwright.
// Each scene is its own recording; marks.json logs when key moments happen so the edit can cut long waits.
//   node scripts/record.mjs [baseUrl] [scene...]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const BASE = process.argv[2] || "http://127.0.0.1:8765/";
const ONLY = process.argv.slice(3);
const OUT = path.resolve("public/recordings");
fs.mkdirSync(OUT, { recursive: true });
const W = 1920, H = 1080;
const marksFile = path.join(OUT, "marks.json");
const marks = fs.existsSync(marksFile) ? JSON.parse(fs.readFileSync(marksFile, "utf8")) : {};

// a visible cursor: headless recordings have none
const CURSOR = `
  window.addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.id = '__cursor';
    c.style.cssText = 'position:fixed;left:-50px;top:-50px;width:22px;height:22px;z-index:2147483647;pointer-events:none;transition:transform .08s';
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l15 9-6.5 1.5L9 19z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>';
    document.body.appendChild(c);
    window.addEventListener('mousemove', (e) => { c.style.left = e.clientX - 3 + 'px'; c.style.top = e.clientY - 2 + 'px'; }, true);
    window.addEventListener('mousedown', () => { c.style.transform = 'scale(.8)'; }, true);
    window.addEventListener('mouseup', () => { c.style.transform = 'scale(1)'; }, true);
  });`;

async function scene(name, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });
  await ctx.addInitScript(CURSOR);
  const page = await ctx.newPage();
  const t0 = Date.now();
  const m = {};
  const mark = (k) => { m[k] = (Date.now() - t0) / 1000; };
  const pause = (s) => page.waitForTimeout(s * 1000);
  const moveTo = async (loc) => {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 25 });
    await pause(0.25);
  };
  const click = async (loc) => { await moveTo(loc); await page.mouse.down(); await page.mouse.up(); };
  try {
    await fn({ page, mark, pause, click, moveTo });
  } finally {
    const video = page.video();
    await ctx.close();
    await browser.close();
    const webm = await video.path();
    const mp4 = path.join(OUT, `${name}.mp4`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", webm, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-r", "30", mp4]);
    fs.unlinkSync(webm);
    marks[name] = { ...m, duration: (Date.now() - t0) / 1000 };
    fs.writeFileSync(marksFile, JSON.stringify(marks, null, 2));
    console.log(`recorded ${name}`, marks[name]);
  }
}

// 1. paste a GitHub URL, watch it analysed in the tab
await scene("analyze", async ({ page, mark, pause, click }) => {
  await page.goto(`${BASE}?ws=acme-shop#/setup`);
  await page.waitForSelector("#gh-url");
  await page.evaluate(() => { sessionStorage.clear(); document.querySelector("#gh-url").value = ""; });
  await pause(1.2);
  await click(page.locator("#gh-url"));
  await page.keyboard.type("github.com/SaumoPal97/flaggraph/tree/main/examples/acme-shop", { delay: 35 });
  await pause(0.5);
  mark("analyze");
  await click(page.getByRole("button", { name: "Analyze" }));
  await page.waitForSelector(".pdone", { timeout: 120000 });
  mark("done");
  await pause(2.5);
  await click(page.getByRole("link", { name: "Open overview →" }));
  await page.waitForSelector(".kpis");
  mark("overview");
  await pause(3.5);
});

// 2. a flag's value flow and plan: the replayOrder trap
await scene("flag", async ({ page, mark, pause, click }) => {
  await page.goto(`${BASE}?ws=acme-shop#/overview`);
  await page.waitForSelector("tr[data-flag='new-checkout-pipeline']");
  await pause(1.5);
  await click(page.locator("tr[data-flag='new-checkout-pipeline'] .key"));
  await page.waitForSelector(".tabs");
  mark("flag");
  await pause(2);
  await click(page.locator(".tabs a[data-tab='flow']"));
  await page.waitForSelector(".diagram svg");
  mark("flow");
  await pause(2.5);
  // the interactive graph: click the parameter the cleanup must keep
  await click(page.locator('.diagram g.node[aria-label="Param useNewPipeline"]'));
  await page.waitForSelector(".inspector.open .insp-issues");
  await page.waitForSelector(".inspector.open pre.code", { timeout: 15000 }).catch(() => {});
  mark("inspect");
  await pause(4.5);
  await click(page.locator('.diagram g.node[aria-label="Function replayOrder"]'));
  await page.waitForSelector(".inspector.open pre.code", { timeout: 15000 }).catch(() => {});
  await pause(4);
});

// 3. Grafana: real flag state, 876 dead lines, the old toolbar
await scene("grafana", async ({ page, mark, pause, click }) => {
  await page.goto(`${BASE}?ws=grafana#/overview`);
  await page.waitForSelector("tr[data-flag='dashboardNewLayouts']", { timeout: 60000 });
  mark("overview");
  await pause(7);
  await click(page.locator("tr[data-flag='dashboardNewLayouts'] .key"));
  await page.waitForSelector(".tabs");
  mark("flag");
  await pause(2.5);
  await click(page.locator(".tabs a[data-tab='flow']"));
  await page.waitForSelector(".diagram svg");
  await page.evaluate(() => document.querySelector(".diagram").scrollIntoView({ block: "start", behavior: "smooth" }));
  mark("flow");
  await pause(2.5);
  // hover traces a deleted component's callers, click opens its real code
  await page.locator('.diagram g.node[aria-label="Function ToolbarActions"]').hover();
  await pause(1.2);
  await click(page.locator('.diagram g.node[aria-label="Function ToolbarActions"]'));
  await page.waitForSelector(".inspector.open pre.code", { timeout: 20000 }).catch(() => {});
  mark("inspect");
  await pause(3);
  const gh = page.locator(".inspector.open a", { hasText: "Open on GitHub" });
  await gh.hover();
  await pause(2.5);
});

// 4. verify a real merged pull request (Copilot's Unleash #11686)
await scene("verify", async ({ page, mark, pause, click }) => {
  await page.goto(`${BASE}?ws=acme-shop#/verify`);
  await page.waitForSelector("[data-pr]");
  await pause(1.5);
  mark("click");
  await click(page.locator("[data-pr='github.com/Unleash/unleash/pull/11686']"));
  await page.waitForSelector(".pstep.done", { timeout: 60000 });
  mark("started");
  await page.waitForSelector(".verify-result", { timeout: 300000 });
  mark("result");
  await pause(1);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("tr")].find((r) => r.textContent.includes("no_new_orphans"));
    row.style.outline = "3px solid #d92d3a"; row.style.outlineOffset = "-3px"; row.style.background = "#fff1f2";
  });
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("tr")].find((r) => r.textContent.includes("no_new_orphans"));
    const pad = document.createElement("div"); pad.style.height = "600px"; document.querySelector("#pr-result").after(pad);
    row.scrollIntoView({ block: "center", behavior: "smooth" });
  });
  mark("checks");
  await pause(6);
});

// 5. under the hood: Relate in the tab, and a Cypher query
await scene("relate", async ({ page, mark, pause, click }) => {
  await page.goto(`${BASE}?ws=grafana#/relate`);
  await page.waitForSelector(".relate-hero", { timeout: 60000 });
  mark("relate");
  await pause(4);
  await click(page.getByRole("link", { name: "Query" }).first());
  await page.waitForSelector(".presets");
  await pause(1);
  mark("query");
  await click(page.locator(".presets button").nth(1));
  await pause(4);
});
