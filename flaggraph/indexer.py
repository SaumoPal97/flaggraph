"""Parse a TypeScript repo and a flag-service export into a FlagGraph.

The graph answers "where does this flag's value go?":

    (:Flag)-[:FLOWS_TO]->(:ConfigField)-[:FLOWS_TO]->(:Param)-[:GUARDS]->(:Branch)-[:IN]->(:Function)

plus the plain code structure around it (files, functions, calls, owners, tests).

The analysis is deliberately small and explainable: it follows boolean values
through local variables, object-literal config fields, call arguments and
function parameters, and records every if/ternary they decide. It does not try
to be a full type checker; anything it cannot follow is reported, not guessed.
"""

from __future__ import annotations

import fnmatch
import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import tree_sitter_typescript as tsts
from tree_sitter import Language, Node, Parser

TS = Language(tsts.language_typescript())
TSX = Language(tsts.language_tsx())

# Call names that read a boolean flag as `name("flag-key", fallback?)`, covering the common SDKs.
# Add your own wrapper with --accessor (for example Unleash's frontend uses `useUiFlag`).
DEFAULT_ACCESSORS = [
    "isEnabled",
    "useFlag",  # Unleash
    "boolVariation",
    "variation",  # LaunchDarkly
    "isOn",
    "useFeatureIsOn",  # GrowthBook
    "isFeatureEnabled",
    "useFeatureFlagEnabled",  # PostHog
    "checkGate",
    "useGateValue",  # Statsig
    "getBooleanValue",
    "useBooleanFlagValue",  # OpenFeature
    "hasFeature",  # Flagsmith
]
SKIP_DIRS = {"node_modules", ".git", "dist", "build", ".next", "coverage"}
# Objects whose properties are flags: config.featureToggles.x (Grafana), _internalFeatureFlags.x, featureFlags?.x.
# More with --flag-object / `flag_objects` in .flaggraph.toml (a call such as useFlags counts too).
FLAG_OBJECT_RE = re.compile(r"feature(flags|toggles)$", re.IGNORECASE)
# Lines that look like a constant condition left behind by a cleanup (`if (false)`, `true ? a : b`, `x && true`).
# Stored per file so `verify` can report only the ones a change introduced.
CONST_COND = re.compile(
    r"\bif\s*\(\s*!?\s*(true|false)\s*\)|\b(true|false)\s*\?|&&\s*true\b|\|\|\s*false\b|!\s*(true|false)\b"
)


# ---------------------------------------------------------------- data model


@dataclass
class Fn:
    id: str
    name: str
    file: str
    start: int
    end: int
    exported: bool
    node: Node | None
    params: list[str] = field(default_factory=list)
    body_hash: str = ""
    is_module: bool = False


@dataclass
class Graph:
    nodes: dict[str, list[dict]] = field(default_factory=dict)  # label -> rows
    rels: dict[str, list[dict]] = field(default_factory=dict)  # type -> rows {s, t, ...}
    warnings: list[str] = field(default_factory=list)

    def node(self, label: str, **props) -> None:
        self.nodes.setdefault(label, []).append(props)

    def rel(self, rtype: str, s: str, t: str, **props) -> None:
        self.rels.setdefault(rtype, []).append({"s": s, "t": t, **props})


def _text(n: Node | None) -> str:
    return n.text.decode("utf-8", "replace") if n is not None else ""


def _line(n: Node) -> int:
    return n.start_point[0] + 1


def _exits(n: Node | None) -> bool:
    """Does this block always leave the function (ends in return / throw)?"""
    if n is None:
        return False
    if n.type in ("return_statement", "throw_statement"):
        return True
    if n.type == "statement_block":
        body = [c for c in n.named_children if c.type != "comment"]
        return bool(body) and body[-1].type in ("return_statement", "throw_statement")
    return False


def _string_value(n: Node | None) -> str | None:
    if n is None or n.type not in ("string", "template_string"):
        return None
    if n.type == "template_string" and any(c.type == "template_substitution" for c in n.named_children):
        return None
    return _text(n)[1:-1]


# ---------------------------------------------------------------- flags + owners


def load_flags(path: Path, today: date | None, stale_days: int) -> dict[str, dict]:
    data = json.loads(path.read_text())
    today = today or date.fromisoformat(data.get("exported_at", date.today().isoformat()))
    out = {}
    for f in data["flags"]:
        on = f.get("on", True)
        rollout = f.get("rollout_percent")
        served = f.get("served_value")
        if not on:
            served = False
        last = f.get("last_changed")
        age = (today - date.fromisoformat(last)).days if last else None
        single_value = served is not None and (not on or rollout in (0, 100))
        if single_value and age is not None and age >= stale_days:
            status = "stale"
        elif single_value:
            status = "recent"
        else:
            status = "active"
        out[f["key"]] = {
            "key": f["key"],
            "description": f.get("description", ""),
            "in_service": True,
            "on": on,
            "rollout_percent": rollout,
            "served_value": served,
            "last_changed": last,
            "days_unchanged": age,
            "status": status,
        }
    return out


def load_codeowners(repo: Path) -> list[tuple[str, str]]:
    for cand in ("CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"):
        p = repo / cand
        if p.exists():
            rules = []
            for line in p.read_text().splitlines():
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                parts = line.split()
                if len(parts) >= 2:
                    rules.append((parts[0], parts[1]))
            return rules
    return []


def owner_of(path: str, rules: list[tuple[str, str]]) -> str | None:
    owner = None
    p = "/" + path
    for pattern, team in rules:  # last match wins, like GitHub
        pat = pattern if pattern.startswith("/") else "**/" + pattern
        if pat.endswith("/"):
            if p.startswith(pat) or fnmatch.fnmatch(p, pat + "*"):
                owner = team
        elif p == pat or fnmatch.fnmatch(p, pat) or p.startswith(pat.rstrip("*")):
            owner = team
    return owner


# ---------------------------------------------------------------- indexer


class Indexer:
    def __init__(
        self,
        repo: Path,
        flags: dict[str, dict],
        accessors: list[str] | None = None,
        include: list[str] | None = None,
        code_only: bool = False,
        flag_objects: list[str] | None = None,
    ):
        self.flag_objects = set(flag_objects or [])
        self.key_consts: dict[str, str] = {}  # "FlagKeys.NewNav" -> "newNav" (object-literal constants and enums)
        self.wrappers: dict[
            str, tuple[str, bool]
        ] = {}  # fn id -> flag it returns (useFlagNewNav = () => useFlag("newNav"))
        self._cur_file: str | None = None
        self.repo = repo
        self.code_only = code_only  # no flag-state export: flags found in code get status "unknown"
        self.include = include or ["."]
        self.flags = flags
        self.accessors = set(accessors or DEFAULT_ACCESSORS)
        self.g = Graph()
        self.files: dict[str, tuple[bytes, Node, bool]] = {}
        self.fns: dict[str, Fn] = {}
        self.by_name: dict[str, list[str]] = {}
        self.imports: dict[str, dict[str, tuple[str, bool]]] = {}  # file -> local name -> (source file, is default)
        self.default_export: dict[str, str] = {}  # file -> name of its default-exported function
        self.lazy_alias: dict[tuple[str, str], tuple[str, str | None]] = {}  # (file, name) -> (file, export)
        self.by_stem: dict[str, list[str]] = {}  # "hooks/useX/useX" -> files, for non-relative imports
        self.config_fields: set[str] = set()
        self._in_condition = 0
        self.seen_flags: dict[str, bool] = {}  # key -> fallback seen in code
        self.branch_seq = 0
        self.param_args: dict[str, list[dict]] = {}  # param id -> one entry per call site

    # -- discovery
    def discover(self) -> None:
        ts, tsx = Parser(TS), Parser(TSX)
        for sub in self.include:
            for root, dirs, files in os.walk(self.repo / sub):
                dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
                for name in files:
                    if name.endswith((".ts", ".tsx")) and not name.endswith(".d.ts"):
                        self._add_file(Path(root) / name, tsx if name.endswith(".tsx") else ts)

    def _add_file(self, full: Path, parser: Parser) -> None:
        rel = full.relative_to(self.repo).as_posix()
        src = full.read_bytes()
        name = full.name
        is_test = (
            ".test." in name or ".spec." in name or "/__tests__/" in rel or rel.startswith("tests/") or "/tests/" in rel
        )
        self.files[rel] = (src, parser.parse(src).root_node, is_test)
        stem = rel.rsplit(".", 1)[0]
        if stem.endswith("/index"):
            stem = stem[: -len("/index")]
        parts = stem.split("/")
        for i in range(len(parts)):
            self.by_stem.setdefault("/".join(parts[i:]), []).append(rel)

    def is_test(self, file: str) -> bool:
        return self.files[file][2]

    # -- pass 1: functions, imports, config fields
    def collect(self) -> None:
        for rel, (_src, root, _is_test) in self.files.items():
            self.imports[rel] = {}
            module = Fn(
                id=f"{rel}::<module>",
                name="<module>",
                file=rel,
                start=1,
                end=root.end_point[0] + 1,
                exported=False,
                node=None,
                is_module=True,
            )
            self._add_fn(module)
            for child in root.named_children:
                self._collect_top(rel, child, exported=False)
        for fn in self.fns.values():  # functions whose whole body returns a flag read are accessors too
            expr = self._returned_expr(fn.node)
            fc = self._flag_call(expr) if expr is not None else None
            if fc:
                self.wrappers[fn.id] = fc
        for _rel, (_src, root, _is_test) in self.files.items():
            for n in self._walk(root):
                if n.type == "pair":
                    key, value = n.child_by_field_name("key"), n.child_by_field_name("value")
                    if key is not None and value is not None and self._flag_call(value):
                        self.config_fields.add(_text(key))

    def _returned_expr(self, fn: Node | None) -> Node | None:
        """The single expression a function returns: `() => x` or `{ return x; }`."""
        body = fn.child_by_field_name("body") if fn is not None else None
        if body is None:
            return None
        if body.type != "statement_block":
            return body
        stmts = [c for c in body.named_children if c.type != "comment"]
        if len(stmts) == 1 and stmts[0].type == "return_statement" and stmts[0].named_children:
            return stmts[0].named_children[0]
        return None

    def _record_consts(self, name: str, value: Node | None) -> None:
        """const FlagKeys = { NewNav: "newNav" } (optionally `as const` / `satisfies`)"""
        while value is not None and value.type in ("as_expression", "satisfies_expression", "parenthesized_expression"):
            value = value.named_children[0] if value.named_children else None
        if value is None or value.type != "object":
            return
        for pr in value.named_children:
            if pr.type == "pair":
                k, v = pr.child_by_field_name("key"), _string_value(pr.child_by_field_name("value"))
                if k is not None and v is not None:
                    self.key_consts[f"{name}.{_string_value(k) or _text(k)}"] = v

    def _collect_top(self, rel: str, n: Node, exported: bool) -> None:
        if n.type == "export_statement":
            is_default = any(c.type == "default" for c in n.children)
            for c in n.named_children:
                if is_default:
                    if c.type == "identifier":
                        self.default_export[rel] = _text(c)
                    elif c.type in ("function_declaration", "class_declaration") and c.child_by_field_name("name"):
                        self.default_export[rel] = _text(c.child_by_field_name("name"))
                self._collect_top(rel, c, exported=True)
        elif n.type == "import_statement":
            source = next((c for c in n.named_children if c.type == "string"), None)
            target = self._resolve_import(rel, _string_value(source) or "")
            if target:
                for clause in n.named_children:
                    if clause.type != "import_clause":
                        continue
                    for c in clause.named_children:
                        if c.type == "identifier":  # import Foo from "./Foo"
                            self.imports[rel][_text(c)] = (target, True)
                for spec in self._walk(n):
                    if spec.type == "import_specifier":
                        name = spec.child_by_field_name("alias") or spec.child_by_field_name("name")
                        orig = _text(spec.child_by_field_name("name"))
                        self.imports[rel][_text(name)] = (target, orig == "default")
        elif n.type in ("function_declaration", "generator_function_declaration"):
            self._fn_from(rel, _text(n.child_by_field_name("name")), n, exported)
        elif n.type == "enum_declaration":
            body = n.child_by_field_name("body")
            for m in body.named_children if body is not None else []:
                if m.type == "enum_assignment":
                    v = _string_value(m.child_by_field_name("value"))
                    if v is not None:
                        self.key_consts[
                            f"{_text(n.child_by_field_name('name'))}.{_text(m.child_by_field_name('name'))}"
                        ] = v
        elif n.type == "lexical_declaration":
            for d in n.named_children:
                if d.type == "variable_declarator":
                    v = d.child_by_field_name("value")
                    if d.child_by_field_name("name") is not None:
                        self._record_consts(_text(d.child_by_field_name("name")), v)
                    if v is not None and v.type in ("arrow_function", "function_expression", "function"):
                        self._fn_from(rel, _text(d.child_by_field_name("name")), v, exported)
                    elif v is not None and v.type == "call_expression" and self._callee_name(v) == "lazy":
                        for sub in self._walk(v):
                            if sub.type == "call_expression" and _text(sub.child_by_field_name("function")) == "import":
                                a = sub.child_by_field_name("arguments")
                                spec = _string_value(a.named_children[0]) if a and a.named_children else None
                                target = self._resolve_import(rel, spec or "")
                                if target:
                                    named = None  # .then((m) => ({ default: m.Named }))
                                    for pr in self._walk(v):
                                        if pr.type == "pair" and _text(pr.child_by_field_name("key")) == "default":
                                            val = pr.child_by_field_name("value")
                                            if val is not None and val.type == "member_expression":
                                                named = _text(val.child_by_field_name("property"))
                                    self.lazy_alias[(rel, _text(d.child_by_field_name("name")))] = (target, named)
                                break
        elif n.type == "class_declaration":
            body = n.child_by_field_name("body")
            for m in body.named_children if body else []:
                if m.type == "method_definition":
                    self._fn_from(rel, _text(m.child_by_field_name("name")), m, exported)

    def _fn_from(self, rel: str, name: str, n: Node, exported: bool) -> None:
        params = []
        fp = n.child_by_field_name("parameters")
        if fp is None:  # single-identifier arrow function: x => ...
            p = n.child_by_field_name("parameter")
            if p is not None:
                params.append(_text(p))
        else:
            for p in fp.named_children:
                pat = p.child_by_field_name("pattern")
                params.append(_text(pat) if pat is not None else _text(p))
        fn = Fn(
            id=f"{rel}::{name}",
            name=name,
            file=rel,
            start=_line(n),
            end=n.end_point[0] + 1,
            exported=exported,
            node=n,
            params=params,
            body_hash=self._body_hash(n),
        )
        self._add_fn(fn)

    @staticmethod
    def _body_hash(n: Node) -> str:
        """Hash of parameters + body only, so renaming a function does not change it."""
        params, body = (
            n.child_by_field_name("parameters") or n.child_by_field_name("parameter"),
            n.child_by_field_name("body"),
        )
        text = (params.text if params is not None else b"") + b"|" + (body.text if body is not None else n.text)
        return hashlib.sha1(text).hexdigest()[:12]

    def _add_fn(self, fn: Fn) -> None:
        self.fns[fn.id] = fn
        if not fn.is_module:
            self.by_name.setdefault(fn.name, []).append(fn.id)

    def _resolve_import(self, rel: str, spec: str) -> str | None:
        for ext in (".js", ".jsx", ".mjs", ".tsx", ".ts"):  # "./x.js" (ESM) or "./x.tsx" pointing at x.ts(x)
            if spec.endswith(ext):
                spec = spec[: -len(ext)]
        if not spec.startswith("."):
            # baseUrl / path-alias imports ("hooks/useX", "@/lib/x"): match by unique path suffix
            spec = spec.split("/", 1)[1] if spec.startswith(("@/", "~/")) else spec
            hits = self.by_stem.get(spec, [])
            return hits[0] if len(hits) == 1 else None
        base = (Path(rel).parent / spec).as_posix()
        parts = []
        for seg in base.split("/"):
            if seg == "..":
                if parts:
                    parts.pop()
            elif seg not in (".", ""):
                parts.append(seg)
        base = "/".join(parts)
        for cand in (base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"):
            if cand in self.files:
                return cand
        return None

    def resolve_call(self, file: str, name: str) -> str | None:
        cands = self.by_name.get(name, [])
        if not cands:
            return None
        same = [c for c in cands if self.fns[c].file == file]
        if same:
            return same[0]
        imp = self.imports.get(file, {}).get(name)
        if imp:
            src, _is_default = imp
            for c in cands:
                if self.fns[c].file == src:
                    return c
        return cands[0] if len(cands) == 1 else None

    def resolve_name(self, file: str, name: str) -> str | None:
        """Like resolve_call, but also follows default imports whose local name differs."""
        hit = self.resolve_call(file, name)
        if hit:
            return hit
        imp = self.imports.get(file, {}).get(name)
        lazy = self.lazy_alias.get((file, name))
        if lazy:
            target, named = lazy
            if named:
                fid = f"{target}::{named}"
                return fid if fid in self.fns else None
            imp = (target, True)
        if imp and imp[1]:
            real = self.default_export.get(imp[0])
            if real:
                fid = f"{imp[0]}::{real}"
                return fid if fid in self.fns else None
        return None

    # -- helpers
    def _walk(self, n: Node):
        stack = [n]
        while stack:
            cur = stack.pop()
            yield cur
            stack.extend(reversed(cur.named_children))

    def _callee_name(self, call: Node) -> str:
        f = call.child_by_field_name("function")
        if f is None:
            return ""
        if f.type == "member_expression":
            return _text(f.child_by_field_name("property"))
        return _text(f)

    def _is_flag_object(self, n: Node | None) -> bool:
        if n is None:
            return False
        if n.type == "identifier":
            name = _text(n)
        elif n.type == "member_expression":
            name = _text(n.child_by_field_name("property"))
        elif n.type == "call_expression":
            name = self._callee_name(n)
        else:
            return False
        return name in self.flag_objects or bool(FLAG_OBJECT_RE.search(name))

    def _flag_member(self, n: Node) -> str | None:
        """config.featureToggles.someToggle / featureToggles['a.b'] -> flag key"""
        if n.type == "member_expression":
            obj, prop = n.child_by_field_name("object"), n.child_by_field_name("property")
            if prop is None or prop.type != "property_identifier" or not self._is_flag_object(obj):
                return None
            parent = n.parent  # flags.isEnabled(...) is a call, not a flag named "isEnabled"
            if parent is not None and parent.type == "call_expression":
                fn = parent.child_by_field_name("function")
                if fn is not None and fn.id == n.id:
                    return None
            return _text(prop)
        if n.type == "subscript_expression" and self._is_flag_object(n.child_by_field_name("object")):
            return _string_value(n.child_by_field_name("index"))
        return None

    def _flag_call(self, n: Node) -> tuple[str, bool] | None:
        """isEnabled("key", fallback) or config.featureToggles.key -> (key, fallback)"""
        while n.type in ("parenthesized_expression", "await_expression", "as_expression", "non_null_expression"):
            if not n.named_children:
                return None
            n = n.named_children[0]
        member = self._flag_member(n)
        if member is not None:
            return member, False
        if n.type == "member_expression" and _text(n.child_by_field_name("property")) == "value":
            inner = n.child_by_field_name("object")  # useFlag("k", false).value
            if inner is not None and inner.type == "call_expression":
                return self._accessor_call(inner) or self._wrapper_call(inner)
        return self._accessor_call(n) or self._wrapper_call(n)

    def _wrapper_call(self, n: Node) -> tuple[str, bool] | None:
        """useFlagNewNav() where useFlagNewNav only returns a flag read"""
        if n.type != "call_expression" or self._cur_file is None or not self.wrappers:
            return None
        target = self.resolve_call(self._cur_file, self._callee_name(n))
        return self.wrappers.get(target) if target else None

    def _key_value(self, n: Node | None) -> str | None:
        """A flag key argument: "newNav", or a constant such as FlagKeys.NewNav"""
        if n is None:
            return None
        v = _string_value(n)
        if v is None and n.type == "member_expression":
            v = self.key_consts.get(_text(n))
        return v

    def _accessor_call(self, n: Node) -> tuple[str, bool] | None:
        """isEnabled("key", fallback) -> (key, fallback)"""
        if n.type != "call_expression" or self._callee_name(n) not in self.accessors:
            return None
        args = n.child_by_field_name("arguments")
        a = args.named_children if args else []
        key = self._key_value(a[0]) if a else None
        if key is None:
            return None
        fallback = len(a) > 1 and a[1].type == "true"
        return key, fallback

    # -- pass 2: data flow inside each function
    def analyze(self) -> None:
        for rel, (_src, root, _) in self.files.items():
            self._cur_file = rel
            module_id = f"{rel}::<module>"
            for child in root.named_children:
                if self._is_decl(child):
                    continue
                self._scan(rel, module_id, child, taint={}, params={}, arms=[])
            for fn in [f for f in self.fns.values() if f.file == rel and not f.is_module]:
                params = {p: f"{fn.id}#{i}" for i, p in enumerate(fn.params)}
                body = fn.node.child_by_field_name("body") if fn.node is not None else None
                if body is not None:
                    self._scan(rel, fn.id, body, taint={}, params=params, arms=[])

    def _is_decl(self, n: Node) -> bool:
        if n.type in (
            "import_statement",
            "function_declaration",
            "interface_declaration",
            "type_alias_declaration",
            "class_declaration",
            "comment",
            "enum_declaration",
        ):
            return True
        if n.type == "export_statement":
            return all(self._is_decl(c) for c in n.named_children)
        if n.type == "lexical_declaration":
            return all(
                d.type == "variable_declarator"
                and d.child_by_field_name("value") is not None
                and d.child_by_field_name("value").type in ("arrow_function", "function_expression")
                for d in n.named_children
            )
        return False

    def source_of(self, file: str, fn_id: str, n: Node, taint: dict, params: dict) -> tuple[str, bool] | None:
        """Which flag-ish source does this boolean expression come from? -> (source id, negated)"""
        if n is None:
            return None
        if n.type in ("parenthesized_expression", "as_expression", "non_null_expression", "await_expression"):
            return self.source_of(file, fn_id, n.named_children[0], taint, params) if n.named_children else None
        if n.type == "unary_expression" and _text(n).startswith("!"):
            inner = self.source_of(file, fn_id, n.child_by_field_name("argument"), taint, params)
            return (inner[0], not inner[1]) if inner else None
        fc = self._flag_call(n)
        if fc:
            key, fallback = fc
            self.seen_flags.setdefault(key, fallback)
            return f"flag:{key}", False
        if n.type == "member_expression":
            prop = _text(n.child_by_field_name("property"))
            if prop in self.config_fields:
                return f"field:{prop}", False
        if n.type == "identifier":
            name = _text(n)
            if name in taint:
                return taint[name]
            if name in params:
                return f"param:{params[name]}", False
        return None

    def _sources_within(self, file, fn_id, n, taint, params) -> list[tuple[str, bool]]:
        found = []
        for sub in self._walk(n):
            if sub.type in ("call_expression", "member_expression", "identifier"):
                s = self.source_of(file, fn_id, sub, taint, params)
                if s and s[0] not in [f[0] for f in found]:
                    found.append(s)
        return found

    def _scan(self, file: str, fn_id: str, n: Node, taint: dict, params: dict, arms: list[str]) -> str | None:
        """Walk one node; returns a branch id when `n` is a flag-guarded early return."""
        t = n.type
        if t == "variable_declarator":
            name_n, value = n.child_by_field_name("name"), n.child_by_field_name("value")
            if name_n is not None and name_n.type == "object_pattern" and self._is_flag_object(value):
                # const { newNav, oldSearch: legacy } = config.featureToggles
                for p in name_n.named_children:
                    if p.type == "shorthand_property_identifier_pattern":
                        key, local = _text(p), _text(p)
                    elif p.type == "pair_pattern" and p.child_by_field_name("value") is not None:
                        key, local = _text(p.child_by_field_name("key")), _text(p.child_by_field_name("value"))
                    else:
                        continue
                    self.seen_flags.setdefault(key, False)
                    taint[local] = (f"flag:{key}", False)
                    self.g.rel(
                        "READS_FLAG",
                        fn_id,
                        f"flag:{key}",
                        line=_line(p),
                        expr=_text(n)[:120],
                        fallback=False,
                        arms=list(arms),
                    )
                return None
            if value is not None:
                self._scan(file, fn_id, value, taint, params, arms)
                s = self.source_of(file, fn_id, value, taint, params)
                if s and name_n is not None and name_n.type == "identifier":
                    taint[_text(name_n)] = s
            return
        if t in ("if_statement", "ternary_expression"):
            cond = n.child_by_field_name("condition")
            then = n.child_by_field_name("consequence")
            alt = n.child_by_field_name("alternative")
            if cond is not None:
                self._in_condition += 1
                self._scan(file, fn_id, cond, taint, params, arms)
                self._in_condition -= 1
            bid = early = None
            if cond is not None:
                direct = self.source_of(file, fn_id, cond, taint, params)
                srcs = [direct] if direct else self._sources_within(file, fn_id, cond, taint, params)
                if srcs:
                    self.branch_seq += 1
                    bid = f"{fn_id}@{_line(n)}"
                    alt_body = alt
                    if alt is not None and alt.type == "else_clause" and alt.named_children:
                        alt_body = alt.named_children[0]
                    kind = "if" if t == "if_statement" else "ternary"
                    else_start = _line(alt_body) if alt_body is not None else None
                    else_end = alt_body.end_point[0] + 1 if alt_body is not None else None
                    rest = self._rest_of_block(n) if t == "if_statement" and alt is None and _exits(then) else []
                    if rest:  # the code after an early return is the implicit else
                        kind, early = "early_return", bid
                        else_start, else_end = _line(rest[0]), rest[-1].end_point[0] + 1
                    self.g.node(
                        "Branch",
                        id=bid,
                        fn=fn_id,
                        file=file,
                        line=_line(n),
                        kind=kind,
                        condition=_text(cond)[:120],
                        simple=direct is not None,
                        then_start=_line(then) if then is not None else None,
                        then_end=then.end_point[0] + 1 if then is not None else None,
                        else_start=else_start,
                        else_end=else_end,
                    )
                    self.g.rel("IN", bid, fn_id)
                    for sid, neg in srcs:
                        self.g.rel("GUARDS", sid, bid, neg=neg, line=_line(n))
            for arm_name, part in (("then", then), ("else", alt)):
                if part is not None:
                    sub_arms = arms + ([f"{bid}:{arm_name}"] if bid else [])
                    self._scan(file, fn_id, part, dict(taint), params, sub_arms)
            return early
        if t == "binary_expression" and self._in_condition == 0:
            # `flag && <NewThing />` / `flag && doIt()`: a conditional without an else
            op = n.child_by_field_name("operator")
            left, right = n.child_by_field_name("left"), n.child_by_field_name("right")
            direct = self.source_of(file, fn_id, left, taint, params) if left is not None else None
            if op is not None and _text(op) == "&&" and direct and right is not None:
                self._scan(file, fn_id, left, taint, params, arms)
                bid = f"{fn_id}@{_line(n)}:{n.start_point[1]}"
                self.g.node(
                    "Branch",
                    id=bid,
                    fn=fn_id,
                    file=file,
                    line=_line(n),
                    kind="and",
                    condition=_text(left)[:120],
                    simple=True,
                    then_start=_line(right),
                    then_end=right.end_point[0] + 1,
                    else_start=None,
                    else_end=None,
                )
                self.g.rel("IN", bid, fn_id)
                self.g.rel("GUARDS", direct[0], bid, neg=direct[1], line=_line(n))
                self._scan(file, fn_id, right, dict(taint), params, [*arms, f"{bid}:then"])
                return
        if t in ("jsx_opening_element", "jsx_self_closing_element"):
            name_n = n.child_by_field_name("name")
            if name_n is not None and name_n.type == "identifier" and _text(name_n)[:1].isupper():
                callee = self.resolve_name(file, _text(name_n))
                if callee and callee != fn_id:
                    self.g.rel(
                        "CALLS",
                        fn_id,
                        callee,
                        line=_line(n),
                        arms=list(arms),
                        args=[],
                        from_test=self.is_test(file),
                        jsx=True,
                    )
        if t == "identifier":
            name = _text(n)
            parent = n.parent
            if (
                (name in self.by_name or name in self.imports.get(file, {}) or (file, name) in self.lazy_alias)
                and parent is not None
                and not (
                    (
                        parent.type == "call_expression"
                        and parent.child_by_field_name("function") is not None
                        and parent.child_by_field_name("function").id == n.id
                    )
                    or parent.type
                    in (
                        "jsx_opening_element",
                        "jsx_self_closing_element",
                        "jsx_closing_element",
                        "import_specifier",
                        "import_clause",
                        "function_declaration",
                        "variable_declarator",
                        "method_definition",
                        "export_statement",
                        "export_specifier",
                    )
                )
            ):
                target = self.resolve_name(file, name)
                if target and target != fn_id:
                    self.g.rel("REFERENCES", fn_id, target, line=_line(n), arms=list(arms))
            return
        if t == "pair":
            key, value = n.child_by_field_name("key"), n.child_by_field_name("value")
            if value is not None:
                self._scan(file, fn_id, value, taint, params, arms)
                s = self.source_of(file, fn_id, value, taint, params)
                if s and key is not None and _text(key) in self.config_fields:
                    self.g.rel(
                        "FLOWS_TO",
                        s[0],
                        f"field:{_text(key)}",
                        neg=s[1],
                        line=_line(n),
                        via="config field",
                        file=file,
                        fn=fn_id,
                    )
            return
        if t in ("member_expression", "subscript_expression"):
            key = self._flag_member(n)
            if key is not None:
                self.seen_flags.setdefault(key, False)
                self.g.rel(
                    "READS_FLAG",
                    fn_id,
                    f"flag:{key}",
                    line=_line(n),
                    expr=_text(n)[:120],
                    fallback=False,
                    arms=list(arms),
                )
                return None
        if t == "member_expression":
            prop = _text(n.child_by_field_name("property"))
            if prop in self.config_fields:
                obj = n.child_by_field_name("object")
                self.g.rel(
                    "READS_FIELD",
                    fn_id,
                    f"field:{prop}",
                    line=_line(n),
                    obj=_text(obj) if obj is not None and obj.type == "identifier" else None,
                )
        if t == "call_expression":
            fc = self._accessor_call(n) or self._wrapper_call(n)
            if fc:
                key, fallback = fc
                self.seen_flags.setdefault(key, fallback)
                self.g.rel(
                    "READS_FLAG",
                    fn_id,
                    f"flag:{key}",
                    line=_line(n),
                    expr=_text(n)[:120],
                    fallback=fallback,
                    arms=list(arms),
                    wrapper=fn_id in self.wrappers,
                )
            else:
                callee = self.resolve_call(file, self._callee_name(n))
                args_n = n.child_by_field_name("arguments")
                args = args_n.named_children if args_n else []
                if callee:
                    arg_kinds = []
                    for i, a in enumerate(args):
                        s = self.source_of(file, fn_id, a, taint, params)
                        pid = f"{callee}#{i}"
                        if a.type in ("true", "false"):
                            kind = f"lit:{a.type}"
                        elif s:
                            kind = f"{s[0]}{'!' if s[1] else ''}"
                        else:
                            kind = "other"
                        arg_kinds.append(kind)
                        if i < len(self.fns[callee].params):
                            self.param_args.setdefault(pid, []).append(
                                {"caller": fn_id, "line": _line(n), "kind": kind, "test": self.is_test(file)}
                            )
                            if s:
                                self.g.rel(
                                    "FLOWS_TO",
                                    s[0],
                                    f"param:{pid}",
                                    neg=s[1],
                                    line=_line(n),
                                    via="call argument",
                                    file=file,
                                    fn=fn_id,
                                )
                    self.g.rel(
                        "CALLS",
                        fn_id,
                        callee,
                        line=_line(n),
                        arms=list(arms),
                        args=arg_kinds,
                        from_test=self.is_test(file),
                    )
        extra: list[str] = []  # arms opened by an early return earlier in this block
        for c in n.named_children:
            if c.type in ("arrow_function", "function_expression") and n.type == "arguments":
                body = c.child_by_field_name("body")
                if body is not None:
                    self._scan(file, fn_id, body, dict(taint), params, arms + extra)
                continue
            early = self._scan(file, fn_id, c, taint, params, arms + extra)
            if early:
                extra = [*extra, f"{early}:else"]
        return None

    def _locals(self, fn: Fn) -> list[str]:
        """Local variables of a function as "name@declLine:use,use" (lines where the name is used)."""
        body = fn.node.child_by_field_name("body") if fn.node is not None else None
        if body is None:
            return []
        decls: dict[str, tuple[int, int]] = {}
        for n in self._walk(body):
            if n.type == "variable_declarator":
                nm = n.child_by_field_name("name")
                if nm is not None and nm.type == "identifier" and _text(nm) not in decls:
                    decls[_text(nm)] = (_line(n), nm.id)
        if not decls:
            return []
        uses: dict[str, list[int]] = {k: [] for k in decls}
        for n in self._walk(body):
            if n.type in ("identifier", "shorthand_property_identifier"):
                name = _text(n)
                if name in decls and n.id != decls[name][1]:
                    uses[name].append(_line(n))
        return [f"{k}@{decls[k][0]}:{','.join(map(str, uses[k]))}" for k in sorted(decls)]

    @staticmethod
    def _rest_of_block(n: Node) -> list[Node]:
        rest, sib = [], n.next_named_sibling
        while sib is not None:
            if sib.type != "comment":
                rest.append(sib)
            sib = sib.next_named_sibling
        return rest

    # -- emit
    def emit(self) -> Graph:
        g = self.g
        rules = load_codeowners(self.repo)
        teams = set()
        for rel, (src, root, is_test) in self.files.items():
            owner = owner_of(rel, rules)
            text = src.decode("utf-8", "replace")
            const_lines = [ln.strip() for ln in text.splitlines() if CONST_COND.search(ln)]
            g.node("File", id=rel, path=rel, is_test=is_test, loc=src.count(b"\n") + 1, const_lines=const_lines)
            if owner:
                teams.add(owner)
                g.rel("OWNED_BY", rel, f"team:{owner}")
            # test files that mention a flag key in a string (mocks, fixtures)
            if is_test:
                for n in self._walk(root):
                    v = _string_value(n) if n.type == "string" else None
                    if v and (v in self.flags or v in self.seen_flags):
                        g.rel("MENTIONS_FLAG", rel, f"flag:{v}", line=_line(n))
        for t in sorted(teams):
            g.node("Team", id=f"team:{t}", name=t)
        for fn in self.fns.values():
            g.node(
                "Function",
                id=fn.id,
                name=fn.name,
                file=fn.file,
                start=fn.start,
                end=fn.end,
                loc=fn.end - fn.start + 1,
                exported=fn.exported,
                is_module=fn.is_module,
                is_test=self.is_test(fn.file),
                body_hash=fn.body_hash,
                params=fn.params,
                locals=self._locals(fn),
            )
            g.rel("DEFINES", fn.file, fn.id)
            for i, p in enumerate(fn.params):
                pid = f"{fn.id}#{i}"
                calls = self.param_args.get(pid, [])
                g.node(
                    "Param",
                    id=f"param:{pid}",
                    name=p,
                    index=i,
                    fn=fn.id,
                    callsites=len([c for c in calls if not c["test"]]),
                    test_callsites=len([c for c in calls if c["test"]]),
                    arg_kinds=[c["kind"] for c in calls if not c["test"]],
                )
                g.rel("PARAM_OF", f"param:{pid}", fn.id)
        for name in sorted(self.config_fields):
            g.node("ConfigField", id=f"field:{name}", name=name)
        keys = set(self.flags) | set(self.seen_flags)
        for key in sorted(keys):
            f = self.flags.get(key)
            if f is None and self.code_only:
                f = {
                    "key": key,
                    "description": "Found in code; flag state not provided",
                    "in_service": None,
                    "on": None,
                    "rollout_percent": None,
                    "served_value": None,
                    "last_changed": None,
                    "days_unchanged": None,
                    "status": "unknown",
                }
            elif f is None:
                fallback = self.seen_flags.get(key, False)
                f = {
                    "key": key,
                    "description": "Referenced in code but missing from the flag service",
                    "in_service": False,
                    "on": None,
                    "rollout_percent": None,
                    "served_value": fallback,
                    "last_changed": None,
                    "days_unchanged": None,
                    "status": "missing",
                }
            g.node("Flag", id=f"flag:{key}", referenced=key in self.seen_flags, **f)
        self._prune_to_flag_reachable()
        # drop edges pointing at things we never created (e.g. params of unknown arity)
        ids = {r["id"] for rows in g.nodes.values() for r in rows}
        for rtype, rows in g.rels.items():
            kept = [r for r in rows if r["s"] in ids and r["t"] in ids]
            if len(kept) != len(rows):
                g.warnings.append(f"{rtype}: skipped {len(rows) - len(kept)} edges to unknown nodes")
            g.rels[rtype] = kept
        return g

    def _prune_to_flag_reachable(self) -> None:
        """Value flow is recorded for every parameter; keep only what a flag can reach."""
        g = self.g
        flows = g.rels.get("FLOWS_TO", [])
        reach = {s for s in (r["s"] for r in flows + g.rels.get("GUARDS", [])) if s.startswith("flag:")}
        changed = True
        while changed:
            changed = False
            for r in flows:
                if r["s"] in reach and r["t"] not in reach:
                    reach.add(r["t"])
                    changed = True
        g.rels["FLOWS_TO"] = [r for r in flows if r["s"] in reach]
        g.rels["GUARDS"] = [r for r in g.rels.get("GUARDS", []) if r["s"] in reach]
        live_branches = {r["t"] for r in g.rels["GUARDS"]}
        g.nodes["Branch"] = [b for b in g.nodes.get("Branch", []) if b["id"] in live_branches]
        g.rels["IN"] = [r for r in g.rels.get("IN", []) if r["s"] in live_branches]
        for rtype in ("CALLS", "REFERENCES", "READS_FLAG"):
            for c in g.rels.get(rtype, []):
                c["arms"] = [a for a in c["arms"] if a.rsplit(":", 1)[0] in live_branches]

    def run(self) -> Graph:
        self.discover()
        self.collect()
        self.analyze()
        return self.emit()


def build_graph(
    repo: str | Path,
    flags_path: str | Path,
    stale_days: int = 30,
    today: date | None = None,
    accessors: list[str] | None = None,
    include: list[str] | None = None,
    flag_objects: list[str] | None = None,
) -> Graph:
    repo = Path(repo)
    flags_path = Path(flags_path)
    if not flags_path.exists():  # code-only mode: plan retirements with `plan --assume`
        return Indexer(repo, {}, accessors, include, code_only=True, flag_objects=flag_objects).run()
    flags = load_flags(flags_path, today, stale_days)
    return Indexer(repo, flags, accessors, include, flag_objects=flag_objects).run()


def build_from_settings(s) -> Graph:
    """Build from a config.Settings (kept duck-typed to avoid an import cycle)."""
    return build_graph(
        s.repo, s.flags, stale_days=s.stale_days, accessors=s.accessors, include=s.include, flag_objects=s.flag_objects
    )
