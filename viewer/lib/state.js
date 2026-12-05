// Shared app state. `S.store` is the Relate (WASM) database for the current workspace.
import { plan } from "../engine/analysis.js";

export const S = {
  store: null, // GraphStore
  ws: null, // {id, kind: "example"|"github"|"folder", label, source, timings, totals, generated_at, scope, flagSource}
  flags: [],
  stale: [],
  plans: new Map(),
  session: null, // last analysed sources, kept so settings can change without refetching
  sort: { key: "dead", dir: -1 },
  filter: "all",
  search: "",
};

export const q = (cypher, params) => S.store.q(cypher, params);

export function getPlan(key, assume = null) {
  const k = `${key}|${assume}`;
  if (!S.plans.has(k)) S.plans.set(k, plan(q, key, assume));
  return S.plans.get(k);
}

// a flag nothing in the indexed code reads is "unreferenced"
export const statusOf = (f) => (f.reads === 0 && f.in_service !== false && f.status !== "unknown" ? "unreferenced" : f.status);
