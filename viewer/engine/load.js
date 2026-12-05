// Loads the two WebAssembly engines from jsDelivr: Relate (the graph database) always, and
// tree-sitter (the parser) only when a repository is analysed in the browser.

export const VERSIONS = { relate: "1.5.0", treeSitter: "0.27.2", grammar: "0.23.2" };
const CDN = "https://cdn.jsdelivr.net/npm";

let relatePromise = null;
let parsersPromise = null;

export function loadRelate() {
  relatePromise ||= (async () => {
    const mod = await import(`${CDN}/@relate/relate-wasm@${VERSIONS.relate}/relate.js`);
    await mod.default();
    return mod.RelateDb;
  })();
  return relatePromise;
}

export function loadParsers() {
  parsersPromise ||= (async () => {
    const base = `${CDN}/web-tree-sitter@${VERSIONS.treeSitter}`;
    const { Parser, Language } = await import(`${base}/web-tree-sitter.js`);
    await Parser.init({ locateFile: () => `${base}/web-tree-sitter.wasm` });
    const grammar = (f) => Language.load(`${CDN}/tree-sitter-typescript@${VERSIONS.grammar}/${f}`);
    const [tsLang, tsxLang] = await Promise.all([grammar("tree-sitter-typescript.wasm"), grammar("tree-sitter-tsx.wasm")]);
    const ts = new Parser(); ts.setLanguage(tsLang);
    const tsx = new Parser(); tsx.setLanguage(tsxLang);
    return { ts, tsx };
  })();
  return parsersPromise;
}
