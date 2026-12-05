// node run.mjs <repo> [flags.json|-] [extra,accessors]  ->  {flags, stale, plans, assumed} from the browser engine
import { flagOverview, plan, staleReport } from "../../viewer/engine/analysis.js";
import { build } from "./engine.mjs";

const [repo, flagsPath, extra] = process.argv.slice(2);
const { store } = build(repo, flagsPath, extra ? extra.split(",") : []);
const overview = flagOverview(store.q);
const plans = Object.fromEntries(overview.map((f) => [f.key, plan(store.q, f.key)]));
const assumed = Object.fromEntries(overview.map((f) => [f.key, { true: plan(store.q, f.key, true), false: plan(store.q, f.key, false) }]));
process.stdout.write(JSON.stringify({ flags: overview, stale: staleReport(store.q), plans, assumed }));
