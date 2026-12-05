// Auto-detection for the setup page: which flag SDK a repository uses, which functions read flags
// (including in-house wrappers), and which flag-service export format an uploaded file is in.
// The provider converters are a port of flaggraph/providers.py.

export const PROVIDERS = {
  unleash: { name: "Unleash", packages: ["@unleash/proxy-client-react", "unleash-proxy-client", "@unleash/nextjs", "unleash-client"],
    accessors: ["useFlag", "isEnabled"], export: 'curl -X POST -H "Authorization: $UNLEASH_ADMIN_TOKEN" -H "Content-Type: application/json" -d \'{"environment":"production"}\' "$UNLEASH_URL/api/admin/features-batch/export" > export.json' },
  launchdarkly: { name: "LaunchDarkly", packages: ["launchdarkly-react-client-sdk", "launchdarkly-js-client-sdk", "@launchdarkly/js-client-sdk", "@launchdarkly/node-server-sdk", "launchdarkly-node-server-sdk"],
    accessors: ["boolVariation", "variation"], export: 'curl -H "Authorization: $LD_API_KEY" "https://app.launchdarkly.com/api/v2/flags/$PROJECT_KEY?env=production" > export.json' },
  growthbook: { name: "GrowthBook", packages: ["@growthbook/growthbook-react", "@growthbook/growthbook"],
    accessors: ["useFeatureIsOn", "isOn"], export: 'curl -H "Authorization: Bearer $GROWTHBOOK_SECRET" "https://api.growthbook.io/api/v1/features" > export.json' },
  posthog: { name: "PostHog", packages: ["posthog-js", "posthog-node"], accessors: ["isFeatureEnabled", "useFeatureFlagEnabled"],
    export: null },
  statsig: { name: "Statsig", packages: ["statsig-js", "@statsig/js-client", "@statsig/react-bindings", "statsig-node"],
    accessors: ["checkGate", "useGateValue"], export: null },
  openfeature: { name: "OpenFeature", packages: ["@openfeature/web-sdk", "@openfeature/react-sdk", "@openfeature/server-sdk"],
    accessors: ["getBooleanValue", "useBooleanFlagValue"], export: null },
  flagsmith: { name: "Flagsmith", packages: ["flagsmith", "flagsmith-nodejs"], accessors: ["hasFeature"], export: null },
};

/** SDKs from package.json dependencies and import statements -> [{id, name, evidence}] */
export function detectSdks(files, extras) {
  const found = new Map();
  const add = (id, evidence) => { if (!found.has(id)) found.set(id, { id, name: PROVIDERS[id].name, evidence: [] }); found.get(id).evidence.push(evidence); };
  for (const [path, textContent] of Object.entries(extras)) {
    if (!path.endsWith("package.json")) continue;
    try {
      const pkg = JSON.parse(textContent);
      const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
      for (const [id, p] of Object.entries(PROVIDERS)) for (const name of p.packages) if (deps[name]) add(id, `${name} in ${path}`);
    } catch { /* not JSON */ }
  }
  for (const f of files) {
    for (const m of f.text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      for (const [id, p] of Object.entries(PROVIDERS)) if (p.packages.includes(m[1]) && (found.get(id)?.evidence.length ?? 0) < 4) add(id, `import in ${f.path}`);
    }
  }
  return [...found.values()];
}

// "useUiFlag", "checkGate", "flagEnabled" yes; "navigate" (contains "gate") no: the word must start a camelCase part
const FLAGGY = /(^|[a-z0-9_$])(Flag|Feature|Toggle|Gate|Experiment)|^(flag|feature|toggle|gate|experiment)/;
/** Functions called like name("literal") whose name looks flag-related, ranked by use -> suggested accessors */
export function suggestAccessors(files, known) {
  const counts = new Map();
  for (const f of files) {
    for (const m of f.text.matchAll(/\b([A-Za-z_$][\w$]*)\(\s*['"]([\w.:/-]+)['"]/g)) {
      const [, name, key] = m;
      if (!FLAGGY.test(name) || known.has(name)) continue;
      if (!counts.has(name)) counts.set(name, { name, calls: 0, keys: new Set() });
      const c = counts.get(name);
      c.calls++;
      if (c.keys.size < 4) c.keys.add(key);
    }
  }
  return [...counts.values()].filter((c) => c.calls >= 2).sort((a, b) => b.calls - a.calls).slice(0, 8)
    .map((c) => ({ ...c, keys: [...c.keys], suggested: /^(use|is|get|has|check)/.test(c.name) }));
}

/** Count calls of each known accessor with a string-literal key. */
export function countAccessors(files, accessors) {
  const counts = Object.fromEntries(accessors.map((a) => [a, 0]));
  const re = new RegExp(`\\b(${accessors.map((a) => a.replace(/[$]/g, "\\$")).join("|")})\\(\\s*['"]`, "g");
  for (const f of files) for (const m of f.text.matchAll(re)) counts[m[1]]++;
  return counts;
}

/** Minimal .flaggraph.toml reader: strings, integers and string arrays. */
export function parseToml(src) {
  const out = {};
  for (const raw of (src || "").split("\n")) {
    const l = raw.replace(/#.*$/, "").trim();
    const m = l.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (!m) continue;
    const v = m[2].trim();
    if (v.startsWith("[")) out[m[1]] = [...v.matchAll(/"([^"]*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]);
    else if (/^\d+$/.test(v)) out[m[1]] = Number(v);
    else out[m[1]] = v.replace(/^["']|["']$/g, "");
  }
  return out;
}

// ---------------------------------------------------------------- flag-state exports

const day = (v) => (v === null || v === undefined || v === "" ? null : typeof v === "number" ? new Date(v).toISOString().slice(0, 10) : String(v).slice(0, 10));
const flagRow = (key, description, on, served, last, created) => ({
  key, description: description || "", on: Boolean(on), rollout_percent: served === null ? null : served ? 100 : 0,
  served_value: served, last_changed: last, created: created ?? null,
});

function fromLaunchDarkly(data, env) {
  return (data.items || []).filter((f) => !f.archived && (f.kind || "boolean") === "boolean").map((f) => {
    const variations = (f.variations || []).map((v) => v.value);
    const e = (f.environments || {})[env] || {};
    let served = null;
    if (!e.on) {
      const off = e.offVariation ?? f.offVariation;
      served = Number.isInteger(off) && off < variations.length ? variations[off] : false;
    } else {
      const ft = e.fallthrough || {};
      const targeted = (e.rules || []).length || (e.targets || []).length || (e.contextTargets || []).length || (e.prerequisites || []).length;
      if (!targeted && Number.isInteger(ft.variation)) served = variations[ft.variation];
      else if (!targeted && ft.rollout) {
        const w = (ft.rollout.variations || []).filter((x) => (x.weight || 0) > 0);
        if (w.length === 1) served = variations[w[0].variation];
      }
    }
    return flagRow(f.key, f.description || f.name, e.on, served, day(e.lastModified || f.creationDate), day(f.creationDate));
  });
}

function fromGrowthBook(data, env) {
  return (data.features || []).filter((f) => !f.archived && (f.valueType || "boolean") === "boolean").map((f) => {
    const e = (f.environments || {})[env] || {};
    const def = String(f.defaultValue ?? "false").toLowerCase() === "true";
    let served = null;
    if (!e.enabled) served = false;
    else {
      const rules = (e.rules || []).filter((r) => r.enabled ?? true);
      if (!rules.length) served = def;
      else if (rules.every((r) => r.type === "force" && !r.condition && !r.savedGroups)
        || rules.every((r) => r.type === "rollout" && !r.condition && Number(r.coverage || 0) >= 1)) {
        served = String(rules[0].value ?? "false").toLowerCase() === "true";
      }
    }
    return flagRow(f.id, f.description, e.enabled, served, day(f.dateUpdated), day(f.dateCreated));
  });
}

function fromUnleash(data, env) {
  const enabled = new Map((data.featureEnvironments || []).map((e) => [`${e.featureName}\0${e.environment}`, e.enabled]));
  const strategies = new Map();
  for (const s of data.featureStrategies || []) {
    if (s.environment === env && !s.disabled) { if (!strategies.has(s.featureName)) strategies.set(s.featureName, []); strategies.get(s.featureName).push(s); }
  }
  return (data.features || []).filter((f) => !f.archived).map((f) => {
    const on = enabled.get(`${f.name}\0${env}`) || false;
    let served = null;
    if (!on) served = false;
    else {
      const strats = strategies.get(f.name) || [];
      const full = strats.filter((s) => !(s.constraints || []).length && !(s.segments || []).length
        && (s.name === "default" || (s.name === "flexibleRollout" && String((s.parameters || {}).rollout ?? "0") === "100")));
      if (!strats.length || full.length) served = true;
    }
    return flagRow(f.name, f.description, on, served, day(f.createdAt), day(f.createdAt));
  });
}

function fromGrafana(data) {
  return (data.items || []).map((item) => {
    const meta = item.metadata || {}, spec = item.spec || {};
    const def = String(spec.expression ?? "false").toLowerCase() === "true";
    const deleted = day(meta.deletionTimestamp);
    const served = (deleted || ["GA", "deprecated"].includes(spec.stage)) && (deleted || spec.stage === "deprecated" || def) ? def : null;
    const note = `${spec.description || ""} [${spec.stage}, owner ${spec.codeowner || "?"}${deleted ? `, marked for deletion ${deleted}` : ""}]`;
    return flagRow(meta.name, note, true, served, deleted || day(meta.creationTimestamp), day(meta.creationTimestamp));
  });
}

/** Detect an uploaded export's format and convert it -> {format, data: flags.json} */
export function convertExport(json, env = "production") {
  const today = new Date().toISOString().slice(0, 10);
  if (Array.isArray(json.flags)) return { format: "flaggraph", data: json };
  if (Array.isArray(json.items) && json.items[0]?.spec?.stage !== undefined) return { format: "grafana", data: { exported_at: today, flags: fromGrafana(json) } };
  if (Array.isArray(json.items)) return { format: "launchdarkly", data: { exported_at: today, flags: fromLaunchDarkly(json, env) } };
  if (Array.isArray(json.featureEnvironments)) return { format: "unleash", data: { exported_at: today, flags: fromUnleash(json, env) } };
  if (Array.isArray(json.features)) return { format: "growthbook", data: { exported_at: today, flags: fromGrowthBook(json, env) } };
  throw new Error("Unrecognised export: expected FlagGraph flags.json, LaunchDarkly, GrowthBook, Unleash or Grafana JSON.");
}
