// Shared loader: the browser engine (viewer/engine) running under Node.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Parser, Language } from "web-tree-sitter";
import init, { RelateDb } from "@relate/relate-wasm";
import { DEFAULT_ACCESSORS, Indexer, loadFlags } from "../../viewer/engine/indexer.js";
import { GraphStore } from "../../viewer/engine/store.js";

const require = createRequire(import.meta.url);
await Parser.init();
const grammar = (f) => Language.load(fs.readFileSync(path.join(path.dirname(require.resolve("tree-sitter-typescript/package.json")), f)));
const ts = new Parser(); ts.setLanguage(await grammar("tree-sitter-typescript.wasm"));
const tsx = new Parser(); tsx.setLanguage(await grammar("tree-sitter-tsx.wasm"));
await init({ module_or_path: fs.readFileSync(require.resolve("@relate/relate-wasm/relate_bg.wasm")) });

export function readRepo(repo) {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", ".git", "dist", "build", ".next", "coverage", ".flaggraph"].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts")) files.push({ path: path.relative(repo, full).split(path.sep).join("/"), text: fs.readFileSync(full, "utf8") });
    }
  };
  walk(repo);
  return files;
}

/** index a repo directory into a fresh Relate (WASM) store */
export function build(repo, flagsPath, extra = []) {
  const files = readRepo(repo);
  const owners = ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"].map((p) => path.join(repo, p)).find((p) => fs.existsSync(p));
  const flags = flagsPath && flagsPath !== "-" && fs.existsSync(flagsPath) ? loadFlags(JSON.parse(fs.readFileSync(flagsPath, "utf8"))) : new Map();
  const graph = new Indexer(files, flags, { ts, tsx }, { codeowners: owners ? fs.readFileSync(owners, "utf8") : "", codeOnly: !flags.size,
    accessors: [...DEFAULT_ACCESSORS, ...extra] }).run();
  const store = new GraphStore(RelateDb);
  store.write(graph);
  return { store, files };
}
