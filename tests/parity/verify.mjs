// node verify.mjs <before-repo> <after-repo> <flags.json|-> <flag> [true|false]  ->  verify result from the browser engine
import { verify } from "../../viewer/engine/verify.js";
import { build } from "./engine.mjs";

const [beforeRepo, afterRepo, flagsPath, key, assumeArg] = process.argv.slice(2);
const before = build(beforeRepo, flagsPath);
const after = build(afterRepo, flagsPath);
const assume = assumeArg === "true" ? true : assumeArg === "false" ? false : null;
const res = verify(before.store.q, after.store.q, new Map(after.files.map((f) => [f.path, f.text])), key, assume);
delete res.plan;
process.stdout.write(JSON.stringify(res));
