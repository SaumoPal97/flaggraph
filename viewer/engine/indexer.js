// FlagGraph indexer, browser edition: a line-for-line port of flaggraph/indexer.py that runs on
// web-tree-sitter. It produces the same graph as the CLI, which is then written into Relate (WASM).
// tests/parity checks that both engines produce the same plans for the demo repository.

export const DEFAULT_ACCESSORS = [
  "isEnabled", "useFlag", // Unleash
  "boolVariation", "variation", // LaunchDarkly
  "isOn", "useFeatureIsOn", // GrowthBook
  "isFeatureEnabled", "useFeatureFlagEnabled", // PostHog
  "checkGate", "useGateValue", // Statsig
  "getBooleanValue", "useBooleanFlagValue", // OpenFeature
  "hasFeature", // Flagsmith
];
export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);
// Objects whose properties are flags: config.featureToggles.x (Grafana), _internalFeatureFlags.x, featureFlags?.x.
export const FLAG_OBJECT_RE = /feature(flags|toggles)$/i;
// Lines that look like a constant condition left behind by a cleanup; stored per file so verify reports new ones only.
export const CONST_COND = /\bif\s*\(\s*!?\s*(true|false)\s*\)|\b(true|false)\s*\?|&&\s*true\b|\|\|\s*false\b|!\s*(true|false)\b/;

const line = (n) => n.startPosition.row + 1;
const endLine = (n) => n.endPosition.row + 1;
const text = (n) => (n ? n.text : "");
const field = (n, f) => (n ? n.childForFieldName(f) : null);

function exits(n) {
  if (!n) return false;
  if (n.type === "return_statement" || n.type === "throw_statement") return true;
  if (n.type === "statement_block") {
    const body = n.namedChildren.filter((c) => c.type !== "comment");
    return body.length > 0 && ["return_statement", "throw_statement"].includes(body[body.length - 1].type);
  }
  return false;
}

function stringValue(n) {
  if (!n || (n.type !== "string" && n.type !== "template_string")) return null;
  if (n.type === "template_string" && n.namedChildren.some((c) => c.type === "template_substitution")) return null;
  return text(n).slice(1, -1);
}

function* walk(n) {
  const stack = [n];
  while (stack.length) {
    const cur = stack.pop();
    yield cur;
    const kids = cur.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

// FNV-1a: a cheap stand-in for the CLI's sha1 body hash (only `verify` uses it, which is CLI-only)
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------- flags + owners

export function loadFlags(data, { today, staleDays = 30 } = {}) {
  const now = today || data.exported_at || new Date().toISOString().slice(0, 10);
  const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  const out = new Map();
  for (const f of data.flags || []) {
    const on = f.on ?? true;
    const rollout = f.rollout_percent ?? null;
    let served = f.served_value ?? null;
    if (!on) served = false;
    const last = f.last_changed ?? null;
    const age = last ? days(now, last) : null;
    const single = served !== null && (!on || rollout === 0 || rollout === 100);
    const status = single && age !== null && age >= staleDays ? "stale" : single ? "recent" : "active";
    out.set(f.key, {
      key: f.key, description: f.description || "", in_service: true, on, rollout_percent: rollout,
      served_value: served, last_changed: last, days_unchanged: age, status,
    });
  }
  return out;
}

export function parseCodeowners(textContent) {
  const rules = [];
  for (const raw of (textContent || "").split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const parts = l.split(/\s+/);
    if (parts.length >= 2) rules.push([parts[0], parts[1]]);
  }
  return rules;
}

function fnmatch(name, pat) {
  let re = "";
  for (const ch of pat) re += ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${re}$`).test(name);
}

export function ownerOf(path, rules) {
  let owner = null;
  const p = `/${path}`;
  for (const [pattern, team] of rules) {
    const pat = pattern.startsWith("/") ? pattern : `**/${pattern}`;
    if (pat.endsWith("/")) {
      if (p.startsWith(pat) || fnmatch(p, `${pat}*`)) owner = team;
    } else if (p === pat || fnmatch(p, pat) || p.startsWith(pat.replace(/\*+$/, ""))) owner = team;
  }
  return owner;
}

// ---------------------------------------------------------------- indexer

export class Indexer {
  /**
   * @param {{path: string, text: string}[]} files  repository files (already filtered to .ts/.tsx)
   * @param {Map} flags  from loadFlags (empty in code-only mode)
   * @param {{ts: Parser, tsx: Parser}} parsers  web-tree-sitter parsers
   */
  constructor(files, flags, parsers, { accessors = DEFAULT_ACCESSORS, codeowners = "", codeOnly = false, flagObjects = [] } = {}) {
    this.flagObjects = new Set(flagObjects);
    this.keyConsts = new Map(); // "FlagKeys.NewNav" -> "newNav" (object-literal constants and enums)
    this.wrappers = new Map(); // fn id -> [key, fallback] for functions that only return a flag read
    this.curFile = null;
    this.input = files;
    this.flags = flags;
    this.parsers = parsers;
    this.accessors = new Set(accessors);
    this.rules = parseCodeowners(codeowners);
    this.codeOnly = codeOnly;
    this.nodes = {};
    this.rels = {};
    this.warnings = [];
    this.files = new Map(); // path -> {src, root, isTest}
    this.fns = new Map();
    this.byName = new Map();
    this.imports = new Map(); // file -> Map(local -> [target, isDefault])
    this.defaultExport = new Map();
    this.lazyAlias = new Map(); // `${file}\0${name}` -> [target, named]
    this.byStem = new Map();
    this.configFields = new Set();
    this.inCondition = 0;
    this.seenFlags = new Map();
    this.paramArgs = new Map();
  }

  node(label, props) { (this.nodes[label] ||= []).push(props); }
  rel(type, s, t, props = {}) { (this.rels[type] ||= []).push({ s, t, ...props }); }
  isTest(file) { return this.files.get(file).isTest; }

  discover() {
    for (const f of this.input) {
      const name = f.path.split("/").pop();
      const isTest = name.includes(".test.") || name.includes(".spec.") || f.path.includes("/__tests__/")
        || f.path.startsWith("tests/") || f.path.includes("/tests/");
      const parser = f.path.endsWith(".tsx") ? this.parsers.tsx : this.parsers.ts;
      const tree = parser.parse(f.text);
      this.files.set(f.path, { src: f.text, root: tree.rootNode, isTest, tree });
      let stem = f.path.replace(/\.[^.]+$/, "");
      if (stem.endsWith("/index")) stem = stem.slice(0, -"/index".length);
      const parts = stem.split("/");
      for (let i = 0; i < parts.length; i++) {
        const k = parts.slice(i).join("/");
        if (!this.byStem.has(k)) this.byStem.set(k, []);
        this.byStem.get(k).push(f.path);
      }
    }
  }

  collect() {
    for (const [rel, { root }] of this.files) {
      this.imports.set(rel, new Map());
      this.addFn({ id: `${rel}::<module>`, name: "<module>", file: rel, start: 1, end: endLine(root),
        exported: false, node: null, params: [], bodyHash: "", isModule: true });
      for (const child of root.namedChildren) this.collectTop(rel, child, false);
    }
    for (const fn of this.fns.values()) { // functions whose whole body returns a flag read are accessors too
      const expr = this.returnedExpr(fn.node);
      const fc = expr ? this.flagCall(expr) : null;
      if (fc) this.wrappers.set(fn.id, fc);
    }
    for (const { root } of this.files.values()) {
      for (const n of walk(root)) {
        if (n.type === "pair") {
          const key = field(n, "key"), value = field(n, "value");
          if (key && value && this.flagCall(value)) this.configFields.add(text(key));
        }
      }
    }
  }

  /** The single expression a function returns: `() => x` or `{ return x; }`. */
  returnedExpr(fnNode) {
    const body = fnNode ? field(fnNode, "body") : null;
    if (!body) return null;
    if (body.type !== "statement_block") return body;
    const stmts = body.namedChildren.filter((c) => c.type !== "comment");
    return stmts.length === 1 && stmts[0].type === "return_statement" && stmts[0].namedChildren.length ? stmts[0].namedChildren[0] : null;
  }

  /** const FlagKeys = { NewNav: "newNav" } (optionally `as const` / `satisfies`) */
  recordConsts(name, value) {
    while (value && ["as_expression", "satisfies_expression", "parenthesized_expression"].includes(value.type)) value = value.namedChildren[0] || null;
    if (!value || value.type !== "object") return;
    for (const pr of value.namedChildren) {
      if (pr.type !== "pair") continue;
      const k = field(pr, "key"), v = stringValue(field(pr, "value"));
      if (k && v !== null) this.keyConsts.set(`${name}.${stringValue(k) ?? text(k)}`, v);
    }
  }

  collectTop(rel, n, exported) {
    if (n.type === "export_statement") {
      const isDefault = n.children.some((c) => c.type === "default");
      for (const c of n.namedChildren) {
        if (isDefault) {
          if (c.type === "identifier") this.defaultExport.set(rel, text(c));
          else if (["function_declaration", "class_declaration"].includes(c.type) && field(c, "name"))
            this.defaultExport.set(rel, text(field(c, "name")));
        }
        this.collectTop(rel, c, true);
      }
    } else if (n.type === "import_statement") {
      const source = n.namedChildren.find((c) => c.type === "string");
      const target = this.resolveImport(rel, stringValue(source) || "");
      if (target) {
        for (const clause of n.namedChildren) {
          if (clause.type !== "import_clause") continue;
          for (const c of clause.namedChildren) if (c.type === "identifier") this.imports.get(rel).set(text(c), [target, true]);
        }
        for (const spec of walk(n)) {
          if (spec.type === "import_specifier") {
            const name = field(spec, "alias") || field(spec, "name");
            this.imports.get(rel).set(text(name), [target, text(field(spec, "name")) === "default"]);
          }
        }
      }
    } else if (n.type === "function_declaration" || n.type === "generator_function_declaration") {
      this.fnFrom(rel, text(field(n, "name")), n, exported);
    } else if (n.type === "enum_declaration") {
      const body = field(n, "body");
      for (const m of body ? body.namedChildren : []) {
        if (m.type !== "enum_assignment") continue;
        const v = stringValue(field(m, "value"));
        if (v !== null) this.keyConsts.set(`${text(field(n, "name"))}.${text(field(m, "name"))}`, v);
      }
    } else if (n.type === "lexical_declaration") {
      for (const d of n.namedChildren) {
        if (d.type !== "variable_declarator") continue;
        const v = field(d, "value");
        if (field(d, "name")) this.recordConsts(text(field(d, "name")), v);
        if (v && ["arrow_function", "function_expression", "function"].includes(v.type)) {
          this.fnFrom(rel, text(field(d, "name")), v, exported);
        } else if (v && v.type === "call_expression" && this.calleeName(v) === "lazy") {
          for (const sub of walk(v)) {
            if (sub.type === "call_expression" && text(field(sub, "function")) === "import") {
              const a = field(sub, "arguments");
              const spec = a && a.namedChildren.length ? stringValue(a.namedChildren[0]) : null;
              const target = this.resolveImport(rel, spec || "");
              if (target) {
                let named = null; // .then((m) => ({ default: m.Named }))
                for (const pr of walk(v)) {
                  if (pr.type === "pair" && text(field(pr, "key")) === "default") {
                    const val = field(pr, "value");
                    if (val && val.type === "member_expression") named = text(field(val, "property"));
                  }
                }
                this.lazyAlias.set(`${rel}\0${text(field(d, "name"))}`, [target, named]);
              }
              break;
            }
          }
        }
      }
    } else if (n.type === "class_declaration") {
      const body = field(n, "body");
      for (const m of body ? body.namedChildren : []) {
        if (m.type === "method_definition") this.fnFrom(rel, text(field(m, "name")), m, exported);
      }
    }
  }

  fnFrom(rel, name, n, exported) {
    const params = [];
    const fp = field(n, "parameters");
    if (!fp) {
      const p = field(n, "parameter");
      if (p) params.push(text(p));
    } else {
      for (const p of fp.namedChildren) {
        const pat = field(p, "pattern");
        params.push(pat ? text(pat) : text(p));
      }
    }
    this.addFn({ id: `${rel}::${name}`, name, file: rel, start: line(n), end: endLine(n), exported, node: n,
      params, bodyHash: hash(`${text(field(n, "parameters") || field(n, "parameter"))}|${field(n, "body") ? text(field(n, "body")) : n.text}`), isModule: false });
  }

  addFn(fn) {
    this.fns.set(fn.id, fn);
    if (!fn.isModule) {
      if (!this.byName.has(fn.name)) this.byName.set(fn.name, []);
      this.byName.get(fn.name).push(fn.id);
    }
  }

  resolveImport(rel, spec) {
    for (const ext of [".js", ".jsx", ".mjs", ".tsx", ".ts"]) if (spec.endsWith(ext)) spec = spec.slice(0, -ext.length);
    if (!spec.startsWith(".")) {
      if (spec.startsWith("@/") || spec.startsWith("~/")) spec = spec.split("/").slice(1).join("/");
      const hits = this.byStem.get(spec) || [];
      return hits.length === 1 ? hits[0] : null;
    }
    const dir = rel.split("/").slice(0, -1);
    const parts = [];
    for (const seg of [...dir, ...spec.split("/")].join("/").split("/")) {
      if (seg === "..") parts.pop();
      else if (seg !== "." && seg !== "") parts.push(seg);
    }
    const base = parts.join("/");
    for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (this.files.has(cand)) return cand;
    return null;
  }

  resolveCall(file, name) {
    const cands = this.byName.get(name) || [];
    if (!cands.length) return null;
    const same = cands.filter((c) => this.fns.get(c).file === file);
    if (same.length) return same[0];
    const imp = this.imports.get(file)?.get(name);
    if (imp) for (const c of cands) if (this.fns.get(c).file === imp[0]) return c;
    return cands.length === 1 ? cands[0] : null;
  }

  resolveName(file, name) {
    const hit = this.resolveCall(file, name);
    if (hit) return hit;
    let imp = this.imports.get(file)?.get(name);
    const lazy = this.lazyAlias.get(`${file}\0${name}`);
    if (lazy) {
      const [target, named] = lazy;
      if (named) {
        const fid = `${target}::${named}`;
        return this.fns.has(fid) ? fid : null;
      }
      imp = [target, true];
    }
    if (imp && imp[1]) {
      const real = this.defaultExport.get(imp[0]);
      if (real) {
        const fid = `${imp[0]}::${real}`;
        return this.fns.has(fid) ? fid : null;
      }
    }
    return null;
  }

  calleeName(call) {
    const f = field(call, "function");
    if (!f) return "";
    return f.type === "member_expression" ? text(field(f, "property")) : text(f);
  }

  isFlagObject(n) {
    if (!n) return false;
    const name = n.type === "identifier" ? text(n) : n.type === "member_expression" ? text(field(n, "property"))
      : n.type === "call_expression" ? this.calleeName(n) : null;
    return name !== null && (this.flagObjects.has(name) || FLAG_OBJECT_RE.test(name));
  }

  /** config.featureToggles.someToggle / featureToggles['a.b'] -> flag key */
  flagMember(n) {
    if (n.type === "member_expression") {
      const prop = field(n, "property");
      if (!prop || prop.type !== "property_identifier" || !this.isFlagObject(field(n, "object"))) return null;
      const parent = n.parent; // flags.isEnabled(...) is a call, not a flag named "isEnabled"
      if (parent && parent.type === "call_expression" && field(parent, "function")?.id === n.id) return null;
      return text(prop);
    }
    if (n.type === "subscript_expression" && this.isFlagObject(field(n, "object"))) return stringValue(field(n, "index"));
    return null;
  }

  flagCall(n) {
    while (["parenthesized_expression", "await_expression", "as_expression", "non_null_expression"].includes(n.type)) {
      if (!n.namedChildren.length) return null;
      n = n.namedChildren[0];
    }
    const member = this.flagMember(n);
    if (member !== null) return [member, false];
    if (n.type === "member_expression" && text(field(n, "property")) === "value") {
      const inner = field(n, "object"); // useFlag("k", false).value
      if (inner && inner.type === "call_expression") return this.accessorCall(inner) || this.wrapperCall(inner);
    }
    return this.accessorCall(n) || this.wrapperCall(n);
  }

  /** useFlagNewNav() where useFlagNewNav only returns a flag read */
  wrapperCall(n) {
    if (n.type !== "call_expression" || this.curFile === null || !this.wrappers.size) return null;
    const target = this.resolveCall(this.curFile, this.calleeName(n));
    return target ? this.wrappers.get(target) || null : null;
  }

  /** A flag key argument: "newNav", or a constant such as FlagKeys.NewNav */
  keyValue(n) {
    if (!n) return null;
    let v = stringValue(n);
    if (v === null && n.type === "member_expression") v = this.keyConsts.get(text(n)) ?? null;
    return v;
  }

  accessorCall(n) {
    if (n.type !== "call_expression" || !this.accessors.has(this.calleeName(n))) return null;
    const args = field(n, "arguments");
    const a = args ? args.namedChildren : [];
    const key = a.length ? this.keyValue(a[0]) : null;
    if (key === null) return null;
    return [key, a.length > 1 && a[1].type === "true"];
  }

  analyze() {
    for (const [rel, { root }] of this.files) {
      this.curFile = rel;
      const moduleId = `${rel}::<module>`;
      for (const child of root.namedChildren) {
        if (!this.isDecl(child)) this.scan(rel, moduleId, child, new Map(), new Map(), []);
      }
      for (const fn of this.fns.values()) {
        if (fn.file !== rel || fn.isModule) continue;
        const params = new Map(fn.params.map((p, i) => [p, `${fn.id}#${i}`]));
        const body = fn.node ? field(fn.node, "body") : null;
        if (body) this.scan(rel, fn.id, body, new Map(), params, []);
      }
    }
  }

  isDecl(n) {
    if (["import_statement", "function_declaration", "interface_declaration", "type_alias_declaration",
      "class_declaration", "comment", "enum_declaration"].includes(n.type)) return true;
    if (n.type === "export_statement") return n.namedChildren.every((c) => this.isDecl(c));
    if (n.type === "lexical_declaration") {
      return n.namedChildren.every((d) => d.type === "variable_declarator" && field(d, "value")
        && ["arrow_function", "function_expression"].includes(field(d, "value").type));
    }
    return false;
  }

  sourceOf(file, fnId, n, taint, params) {
    if (!n) return null;
    if (["parenthesized_expression", "as_expression", "non_null_expression", "await_expression"].includes(n.type)) {
      return n.namedChildren.length ? this.sourceOf(file, fnId, n.namedChildren[0], taint, params) : null;
    }
    if (n.type === "unary_expression" && text(n).startsWith("!")) {
      const inner = this.sourceOf(file, fnId, field(n, "argument"), taint, params);
      return inner ? [inner[0], !inner[1]] : null;
    }
    const fc = this.flagCall(n);
    if (fc) {
      if (!this.seenFlags.has(fc[0])) this.seenFlags.set(fc[0], fc[1]);
      return [`flag:${fc[0]}`, false];
    }
    if (n.type === "member_expression") {
      const prop = text(field(n, "property"));
      if (this.configFields.has(prop)) return [`field:${prop}`, false];
    }
    if (n.type === "identifier") {
      const name = text(n);
      if (taint.has(name)) return taint.get(name);
      if (params.has(name)) return [`param:${params.get(name)}`, false];
    }
    return null;
  }

  sourcesWithin(file, fnId, n, taint, params) {
    const found = [];
    for (const sub of walk(n)) {
      if (["call_expression", "member_expression", "identifier"].includes(sub.type)) {
        const s = this.sourceOf(file, fnId, sub, taint, params);
        if (s && !found.some((f) => f[0] === s[0])) found.push(s);
      }
    }
    return found;
  }

  /** Local variables of a function as "name@declLine:use,use" (lines where the name is used). */
  locals(fn) {
    const body = fn.node ? field(fn.node, "body") : null;
    if (!body) return [];
    const decls = new Map();
    for (const n of walk(body)) {
      if (n.type === "variable_declarator") {
        const nm = field(n, "name");
        if (nm && nm.type === "identifier" && !decls.has(text(nm))) decls.set(text(nm), [line(n), nm.id]);
      }
    }
    if (!decls.size) return [];
    const uses = new Map([...decls.keys()].map((k) => [k, []]));
    for (const n of walk(body)) {
      if (n.type === "identifier" || n.type === "shorthand_property_identifier") {
        const d = decls.get(text(n));
        if (d && n.id !== d[1]) uses.get(text(n)).push(line(n));
      }
    }
    return [...decls.keys()].sort().map((k) => `${k}@${decls.get(k)[0]}:${uses.get(k).join(",")}`);
  }

  restOfBlock(n) {
    const rest = [];
    for (let sib = n.nextNamedSibling; sib; sib = sib.nextNamedSibling) if (sib.type !== "comment") rest.push(sib);
    return rest;
  }

  /** Walk one node; returns a branch id when `n` is a flag-guarded early return. */
  scan(file, fnId, n, taint, params, arms) {
    const t = n.type;
    if (t === "variable_declarator") {
      const nameN = field(n, "name"), value = field(n, "value");
      if (nameN && nameN.type === "object_pattern" && this.isFlagObject(value)) {
        // const { newNav, oldSearch: legacy } = config.featureToggles
        for (const p of nameN.namedChildren) {
          let key, local;
          if (p.type === "shorthand_property_identifier_pattern") { key = text(p); local = text(p); }
          else if (p.type === "pair_pattern" && field(p, "value")) { key = text(field(p, "key")); local = text(field(p, "value")); }
          else continue;
          if (!this.seenFlags.has(key)) this.seenFlags.set(key, false);
          taint.set(local, [`flag:${key}`, false]);
          this.rel("READS_FLAG", fnId, `flag:${key}`, { line: line(p), expr: text(n).slice(0, 120), fallback: false, arms: [...arms] });
        }
        return null;
      }
      if (value) {
        this.scan(file, fnId, value, taint, params, arms);
        const s = this.sourceOf(file, fnId, value, taint, params);
        if (s && nameN && nameN.type === "identifier") taint.set(text(nameN), s);
      }
      return null;
    }
    if (t === "if_statement" || t === "ternary_expression") {
      const cond = field(n, "condition"), then = field(n, "consequence"), alt = field(n, "alternative");
      if (cond) {
        this.inCondition++;
        this.scan(file, fnId, cond, taint, params, arms);
        this.inCondition--;
      }
      let bid = null, early = null;
      if (cond) {
        const direct = this.sourceOf(file, fnId, cond, taint, params);
        const srcs = direct ? [direct] : this.sourcesWithin(file, fnId, cond, taint, params);
        if (srcs.length) {
          bid = `${fnId}@${line(n)}`;
          let altBody = alt;
          if (alt && alt.type === "else_clause" && alt.namedChildren.length) altBody = alt.namedChildren[0];
          let kind = t === "if_statement" ? "if" : "ternary";
          let elseStart = altBody ? line(altBody) : null, elseEnd = altBody ? endLine(altBody) : null;
          const rest = t === "if_statement" && !alt && exits(then) ? this.restOfBlock(n) : [];
          if (rest.length) {
            kind = "early_return";
            early = bid;
            elseStart = line(rest[0]);
            elseEnd = endLine(rest[rest.length - 1]);
          }
          this.node("Branch", { id: bid, fn: fnId, file, line: line(n), kind, condition: text(cond).slice(0, 120),
            simple: direct !== null, then_start: then ? line(then) : null, then_end: then ? endLine(then) : null,
            else_start: elseStart, else_end: elseEnd });
          this.rel("IN", bid, fnId);
          for (const [sid, neg] of srcs) this.rel("GUARDS", sid, bid, { neg, line: line(n) });
        }
      }
      for (const [armName, part] of [["then", then], ["else", alt]]) {
        if (part) this.scan(file, fnId, part, new Map(taint), params, bid ? [...arms, `${bid}:${armName}`] : arms);
      }
      return early;
    }
    if (t === "binary_expression" && this.inCondition === 0) {
      const op = field(n, "operator"), left = field(n, "left"), right = field(n, "right");
      const direct = left ? this.sourceOf(file, fnId, left, taint, params) : null;
      if (op && text(op) === "&&" && direct && right) {
        this.scan(file, fnId, left, taint, params, arms);
        const bid = `${fnId}@${line(n)}:${n.startPosition.column}`;
        this.node("Branch", { id: bid, fn: fnId, file, line: line(n), kind: "and", condition: text(left).slice(0, 120),
          simple: true, then_start: line(right), then_end: endLine(right), else_start: null, else_end: null });
        this.rel("IN", bid, fnId);
        this.rel("GUARDS", direct[0], bid, { neg: direct[1], line: line(n) });
        this.scan(file, fnId, right, new Map(taint), params, [...arms, `${bid}:then`]);
        return null;
      }
    }
    if (t === "jsx_opening_element" || t === "jsx_self_closing_element") {
      const nameN = field(n, "name");
      if (nameN && nameN.type === "identifier" && /^[A-Z]/.test(text(nameN))) {
        const callee = this.resolveName(file, text(nameN));
        if (callee && callee !== fnId) {
          this.rel("CALLS", fnId, callee, { line: line(n), arms: [...arms], args: [], from_test: this.isTest(file), jsx: true });
        }
      }
    }
    if (t === "identifier") {
      const name = text(n), parent = n.parent;
      if ((this.byName.has(name) || this.imports.get(file)?.has(name) || this.lazyAlias.has(`${file}\0${name}`))
        && parent
        && !((parent.type === "call_expression" && field(parent, "function")?.id === n.id)
          || ["jsx_opening_element", "jsx_self_closing_element", "jsx_closing_element", "import_specifier", "import_clause",
            "function_declaration", "variable_declarator", "method_definition", "export_statement", "export_specifier"].includes(parent.type))) {
        const target = this.resolveName(file, name);
        if (target && target !== fnId) this.rel("REFERENCES", fnId, target, { line: line(n), arms: [...arms] });
      }
      return null;
    }
    if (t === "pair") {
      const key = field(n, "key"), value = field(n, "value");
      if (value) {
        this.scan(file, fnId, value, taint, params, arms);
        const s = this.sourceOf(file, fnId, value, taint, params);
        if (s && key && this.configFields.has(text(key))) {
          this.rel("FLOWS_TO", s[0], `field:${text(key)}`, { neg: s[1], line: line(n), via: "config field", file, fn: fnId });
        }
      }
      return null;
    }
    if (t === "member_expression" || t === "subscript_expression") {
      const key = this.flagMember(n);
      if (key !== null) {
        if (!this.seenFlags.has(key)) this.seenFlags.set(key, false);
        this.rel("READS_FLAG", fnId, `flag:${key}`, { line: line(n), expr: text(n).slice(0, 120), fallback: false, arms: [...arms] });
        return null;
      }
    }
    if (t === "member_expression") {
      const prop = text(field(n, "property"));
      if (this.configFields.has(prop)) {
        const obj = field(n, "object");
        this.rel("READS_FIELD", fnId, `field:${prop}`, { line: line(n), obj: obj && obj.type === "identifier" ? text(obj) : null });
      }
    }
    if (t === "call_expression") {
      const fc = this.accessorCall(n) || this.wrapperCall(n);
      if (fc) {
        if (!this.seenFlags.has(fc[0])) this.seenFlags.set(fc[0], fc[1]);
        this.rel("READS_FLAG", fnId, `flag:${fc[0]}`, { line: line(n), expr: text(n).slice(0, 120), fallback: fc[1], arms: [...arms],
          wrapper: this.wrappers.has(fnId) });
      } else {
        const callee = this.resolveCall(file, this.calleeName(n));
        const argsN = field(n, "arguments");
        const args = argsN ? argsN.namedChildren : [];
        if (callee) {
          const argKinds = [];
          args.forEach((a, i) => {
            const s = this.sourceOf(file, fnId, a, taint, params);
            const pid = `${callee}#${i}`;
            const kind = a.type === "true" || a.type === "false" ? `lit:${a.type}` : s ? `${s[0]}${s[1] ? "!" : ""}` : "other";
            argKinds.push(kind);
            if (i < this.fns.get(callee).params.length) {
              if (!this.paramArgs.has(pid)) this.paramArgs.set(pid, []);
              this.paramArgs.get(pid).push({ caller: fnId, line: line(n), kind, test: this.isTest(file) });
              if (s) this.rel("FLOWS_TO", s[0], `param:${pid}`, { neg: s[1], line: line(n), via: "call argument", file, fn: fnId });
            }
          });
          this.rel("CALLS", fnId, callee, { line: line(n), arms: [...arms], args: argKinds, from_test: this.isTest(file) });
        }
      }
    }
    let extra = [];
    for (const c of n.namedChildren) {
      if ((c.type === "arrow_function" || c.type === "function_expression") && n.type === "arguments") {
        const body = field(c, "body");
        if (body) this.scan(file, fnId, body, new Map(taint), params, [...arms, ...extra]);
        continue;
      }
      const early = this.scan(file, fnId, c, taint, params, [...arms, ...extra]);
      if (early) extra = [...extra, `${early}:else`];
    }
    return null;
  }

  emit() {
    const teams = new Set();
    for (const [rel, { src, root, isTest }] of this.files) {
      const owner = ownerOf(rel, this.rules);
      const constLines = src.split(/\r\n|\r|\n/).filter((l) => CONST_COND.test(l)).map((l) => l.trim());
      this.node("File", { id: rel, path: rel, is_test: isTest, loc: src.split("\n").length, const_lines: constLines });
      if (owner) {
        teams.add(owner);
        this.rel("OWNED_BY", rel, `team:${owner}`);
      }
      if (isTest) {
        for (const n of walk(root)) {
          const v = n.type === "string" ? stringValue(n) : null;
          if (v && (this.flags.has(v) || this.seenFlags.has(v))) this.rel("MENTIONS_FLAG", rel, `flag:${v}`, { line: line(n) });
        }
      }
    }
    for (const t of [...teams].sort()) this.node("Team", { id: `team:${t}`, name: t });
    for (const fn of this.fns.values()) {
      this.node("Function", { id: fn.id, name: fn.name, file: fn.file, start: fn.start, end: fn.end, loc: fn.end - fn.start + 1,
        exported: fn.exported, is_module: fn.isModule, is_test: this.isTest(fn.file), body_hash: fn.bodyHash, params: fn.params,
        locals: this.locals(fn) });
      this.rel("DEFINES", fn.file, fn.id);
      fn.params.forEach((p, i) => {
        const pid = `${fn.id}#${i}`;
        const calls = this.paramArgs.get(pid) || [];
        this.node("Param", { id: `param:${pid}`, name: p, index: i, fn: fn.id,
          callsites: calls.filter((c) => !c.test).length, test_callsites: calls.filter((c) => c.test).length,
          arg_kinds: calls.filter((c) => !c.test).map((c) => c.kind) });
        this.rel("PARAM_OF", `param:${pid}`, fn.id);
      });
    }
    for (const name of [...this.configFields].sort()) this.node("ConfigField", { id: `field:${name}`, name });
    const keys = [...new Set([...this.flags.keys(), ...this.seenFlags.keys()])].sort();
    for (const key of keys) {
      let f = this.flags.get(key);
      if (!f) {
        f = this.codeOnly
          ? { key, description: "Found in code; flag state not provided", in_service: null, on: null, rollout_percent: null,
            served_value: null, last_changed: null, days_unchanged: null, status: "unknown" }
          : { key, description: "Referenced in code but missing from the flag service", in_service: false, on: null,
            rollout_percent: null, served_value: this.seenFlags.get(key) ?? false, last_changed: null, days_unchanged: null,
            status: "missing" };
      }
      this.node("Flag", { id: `flag:${key}`, referenced: this.seenFlags.has(key), ...f });
    }
    this.pruneToFlagReachable();
    const ids = new Set(Object.values(this.nodes).flat().map((r) => r.id));
    for (const [type, rows] of Object.entries(this.rels)) {
      const kept = rows.filter((r) => ids.has(r.s) && ids.has(r.t));
      if (kept.length !== rows.length) this.warnings.push(`${type}: skipped ${rows.length - kept.length} edges to unknown nodes`);
      this.rels[type] = kept;
    }
    return { nodes: this.nodes, rels: this.rels, warnings: this.warnings };
  }

  pruneToFlagReachable() {
    const flows = this.rels.FLOWS_TO || [];
    const reach = new Set([...flows, ...(this.rels.GUARDS || [])].map((r) => r.s).filter((s) => s.startsWith("flag:")));
    for (let changed = true; changed;) {
      changed = false;
      for (const r of flows) if (reach.has(r.s) && !reach.has(r.t)) { reach.add(r.t); changed = true; }
    }
    this.rels.FLOWS_TO = flows.filter((r) => reach.has(r.s));
    this.rels.GUARDS = (this.rels.GUARDS || []).filter((r) => reach.has(r.s));
    const live = new Set(this.rels.GUARDS.map((r) => r.t));
    this.nodes.Branch = (this.nodes.Branch || []).filter((b) => live.has(b.id));
    this.rels.IN = (this.rels.IN || []).filter((r) => live.has(r.s));
    for (const type of ["CALLS", "REFERENCES", "READS_FLAG"]) {
      for (const c of this.rels[type] || []) c.arms = c.arms.filter((a) => live.has(a.slice(0, a.lastIndexOf(":"))));
    }
  }

  run() {
    this.discover();
    this.collect();
    this.analyze();
    const g = this.emit();
    for (const f of this.files.values()) f.tree.delete(); // free WASM memory
    return g;
  }
}
