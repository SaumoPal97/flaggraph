// Fetches the TypeScript files of a public GitHub repository straight from the browser:
// one API call for the default branch, one for the file tree, then raw.githubusercontent.com
// (which allows cross-origin requests) for each .ts/.tsx file. Nothing goes through a server.

import { SKIP_DIRS } from "./indexer.js";

/** "github.com/o/r", "https://github.com/o/r/tree/main/src", "o/r" -> {owner, repo, ref, path} */
export function parseRepo(input) {
  const s = String(input || "").trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\.git$/, "").replace(/\/+$/, "");
  const m = s.match(/^(?:github\.com\/)?([\w.-]+)\/([\w.-]+)(?:\/(?:tree|blob)\/([^/]+)(?:\/(.*))?)?$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2], ref: m[3] || null, path: m[4] || "" };
}

async function api(url, token) {
  const res = await fetch(url, { headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (res.status === 403 || res.status === 429) {
    throw new Error("GitHub API rate limit reached (60 requests/hour without a token). Add a token under Advanced, or try again later.");
  }
  if (res.status === 404) throw new Error("Repository not found. It must be public (or add a token with read access under Advanced).");
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  return res.json();
}

/**
 * @returns {{files: {path, text}[], extras: Record<string,string>, sha, ref, skipped, total}}
 * `extras` holds CODEOWNERS, flags.json, .flaggraph.toml and package.json files when present.
 */
export async function fetchRepo({ owner, repo, ref, path }, { include = [], token = "", maxFiles = 6000, onProgress = () => {} } = {}) {
  onProgress({ stage: "tree", message: `Reading ${owner}/${repo}` });
  const meta = await api(`https://api.github.com/repos/${owner}/${repo}`, token);
  const branch = ref || meta.default_branch;
  const tree = await api(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, token);
  // A URL into a subfolder (.../tree/main/apps/web) makes that folder the project root: its flags.json,
  // CODEOWNERS and .flaggraph.toml apply, and paths are reported relative to it.
  const root = (path || "").replace(/^\/+|\/+$/g, "");
  const rel = (p) => (root ? p.slice(root.length + 1) : p);
  const under = (p) => !root || p.startsWith(`${root}/`);
  const roots = include.map((p) => p.replace(/^\.?\/*/, "").replace(/\/+$/, "")).filter((p) => p && p !== ".");
  const inRoots = (p) => !roots.length || roots.some((r) => p === r || p.startsWith(`${r}/`));
  const skip = (p) => p.split("/").some((seg) => SKIP_DIRS.has(seg));
  const blobs = tree.tree.filter((e) => e.type === "blob" && under(e.path));
  let code = blobs.filter((e) => /\.(ts|tsx)$/.test(e.path) && !e.path.endsWith(".d.ts") && inRoots(rel(e.path)) && !skip(e.path));
  const total = code.length;
  if (code.length > maxFiles) code = code.slice(0, maxFiles);
  const wanted = new Set(["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS", "flags.json", ".flaggraph.toml"]);
  const extraPaths = blobs.map((e) => e.path).filter((p) => wanted.has(rel(p)) || (/(^|\/)package\.json$/.test(p) && !skip(p) && rel(p).split("/").length <= 3));
  const raw = (p) => `https://raw.githubusercontent.com/${owner}/${repo}/${tree.sha}/${p.split("/").map(encodeURIComponent).join("/")}`;

  const files = [];
  let done = 0;
  const queue = [...code];
  const worker = async () => {
    while (queue.length) {
      const e = queue.shift();
      const res = await fetch(raw(e.path));
      if (res.ok) files.push({ path: rel(e.path), text: await res.text() });
      done++;
      if (done % 25 === 0 || done === code.length) onProgress({ stage: "files", done, total: code.length, message: `Downloading ${done} / ${code.length} files` });
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  const extras = {};
  await Promise.all(extraPaths.map(async (p) => { const r = await fetch(raw(p)); if (r.ok) extras[rel(p)] = await r.text(); }));
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, extras, sha: tree.sha, ref: branch, total, skipped: total - code.length, truncated: Boolean(tree.truncated), description: meta.description || "" };
}

/** "github.com/o/r/pull/12" or "https://github.com/o/r/pull/12/files" -> {owner, repo, number} */
export function parsePR(input) {
  const m = String(input || "").trim().match(/(?:github\.com\/)?([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/);
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
}

/** The TypeScript folder a PR is mostly about: the two-level prefix of its changed .ts/.tsx files that most share. */
export function suggestFolder(changed) {
  const counts = new Map();
  for (const f of changed) {
    if (!/\.(ts|tsx)$/.test(f.filename)) continue;
    const parts = f.filename.split("/");
    const key = parts.length > 2 ? parts.slice(0, 2).join("/") : parts.length > 1 ? parts[0] : "";
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/**
 * A pull request as two file sets: the base branch (downloaded) and the head (base + only the files the PR changed).
 * @returns {{pr, changed, folder, base: {files, extras, sha}, head: {files}}}
 */
export async function fetchPR({ owner, repo, number }, { folder = null, token = "", maxFiles = 6000, onProgress = () => {} } = {}) {
  onProgress({ stage: "pr", message: `Reading pull request #${number}` });
  const pr = await api(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, token);
  const changed = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await api(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}/files?per_page=100&page=${page}`, token);
    changed.push(...batch);
    if (batch.length < 100) break;
  }
  const root = folder ?? suggestFolder(changed);
  const base = await fetchRepo({ owner, repo, ref: pr.base.sha, path: "" }, { include: root ? [root] : [], token, maxFiles, onProgress });
  onProgress({ stage: "head", message: "Applying the pull request's changes" });
  const files = new Map(base.files.map((f) => [f.path, f.text]));
  const headRepo = pr.head.repo?.full_name || `${owner}/${repo}`;
  const inRoot = (p) => !root || p === root || p.startsWith(`${root}/`);
  const code = (p) => /\.(ts|tsx)$/.test(p) && !p.endsWith(".d.ts") && !p.split("/").some((s) => SKIP_DIRS.has(s)) && inRoot(p);
  const touched = [];
  await Promise.all(changed.map(async (c) => {
    if (c.previous_filename && code(c.previous_filename)) files.delete(c.previous_filename);
    if (!code(c.filename)) return;
    touched.push(c.filename);
    if (c.status === "removed") { files.delete(c.filename); return; }
    const res = await fetch(`https://raw.githubusercontent.com/${headRepo}/${pr.head.sha}/${c.filename.split("/").map(encodeURIComponent).join("/")}`);
    if (!res.ok) throw new Error(`Could not read ${c.filename} at the PR head (${res.status}).`);
    files.set(c.filename, await res.text());
  }));
  return {
    pr, changed, folder: root, touched,
    base: { files: base.files, extras: base.extras, sha: pr.base.sha, total: base.total, skipped: base.skipped },
    head: { files: [...files].map(([path, text]) => ({ path, text })).sort((a, b) => (a.path < b.path ? -1 : 1)) },
  };
}
