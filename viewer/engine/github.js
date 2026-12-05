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
