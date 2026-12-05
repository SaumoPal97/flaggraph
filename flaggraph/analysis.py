"""Cleanup plans computed from the graph.

For a flag whose value no longer changes, walk where that value goes and work out
what becomes constant, which branches die, which parameters and config fields
can go, which functions are left with no callers, which tests need attention,
and who owns all of it.
"""

from __future__ import annotations

from .store import rows

CLEANABLE = {"stale", "missing"}


def _fid(key: str) -> str:
    return f"flag:{key}"


def flag_overview(db) -> list[dict]:
    return rows(
        db,
        """
        MATCH (f:Flag)
        OPTIONAL MATCH (fn:Function)-[r:READS_FLAG]->(f)
        WITH f, count(r) AS reads, collect(DISTINCT fn.file) AS files
        RETURN f.key AS key, f.status AS status, f.served_value AS value, f.rollout_percent AS rollout,
               f.days_unchanged AS days_unchanged, f.in_service AS in_service, f.description AS description,
               reads, files
        ORDER BY key""",
    )


def _describe_source(db, kind: str) -> str:
    """'param:src/a.ts::replayOrder#1!' -> '!forceLegacy (parameter of replayOrder)'"""
    neg = "!" if kind.endswith("!") else ""
    src = kind.rstrip("!")
    if src == "other":
        return "a computed value"
    if src.startswith("param:"):
        r = rows(db, "MATCH (p:Param {id: $id}) RETURN p.name AS name, p.fn AS fn", {"id": src})
        if r:
            return f"`{neg}{r[0]['name']}` (parameter of {r[0]['fn'].split('::')[-1]})"
    return f"`{neg}{src.split(':', 1)[-1]}`"


def _value_of(kind: str, values: dict[str, bool]) -> bool | None:
    if kind == "lit:true":
        return True
    if kind == "lit:false":
        return False
    neg = kind.endswith("!")
    src = kind[:-1] if neg else kind
    if src in values:
        return values[src] != neg
    return None


def plan(db, key: str, assume: bool | None = None) -> dict:
    """Removal plan for `key`. `assume` plans a retirement at that value before it happens."""
    f = rows(db, "MATCH (f:Flag {id: $id}) RETURN f", {"id": _fid(key)})
    if not f:
        raise KeyError(f"unknown flag: {key}")
    flag = dict(f[0]["f"].properties) if hasattr(f[0]["f"], "properties") else dict(f[0]["f"])
    out: dict = {
        "flag": key,
        "status": flag["status"],
        "value": flag.get("served_value"),
        "description": flag.get("description"),
        "in_service": flag.get("in_service"),
        "days_unchanged": flag.get("days_unchanged"),
        "rollout_percent": flag.get("rollout_percent"),
    }
    if assume is not None:
        flag["served_value"] = assume
        out["value"] = assume
        out["assumed"] = True
    if flag["status"] not in CLEANABLE and assume is None:
        out["verdict"] = {
            "active": "keep: the flag still serves different values to different users",
            "recent": "wait: rolled out recently, not stale yet",
            "unknown": "flag state not provided: choose the value it will be retired at",
        }.get(flag["status"], "keep")
        out["steps"] = []
        return out

    v = bool(flag.get("served_value"))
    reads = rows(
        db,
        """MATCH (fn:Function)-[r:READS_FLAG]->(:Flag {id: $id})
                        RETURN fn.id AS fn, fn.name AS name, fn.file AS file, r.line AS line, r.expr AS expr,
                               r.wrapper AS wrapper
                        ORDER BY file, line, fn""",
        {"id": _fid(key)},
    )
    if not reads:
        out["verdict"] = "no references in the indexed code"
        out["steps"] = [
            {
                "kind": "delete_flag",
                "text": f"Nothing in the indexed code reads `{key}`. If no other service reads it either, delete it from the flag service.",
            }
        ]
        out.update(dead_lines=0, files=[], owners=[], functions=[], tests=[], blockers=[], chain=[])
        return out

    # --- 1. the value-flow subgraph reachable from the flag
    flows = rows(
        db,
        """
        MATCH (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x)
        WITH DISTINCT x
        MATCH (x)-[r:FLOWS_TO]->(y)
        RETURN x.id AS s, y.id AS t, labels(y) AS tl, r.neg AS neg, r.line AS line, r.file AS file, r.fn AS fn,
               y.name AS name, y.fn AS param_fn, y.callsites AS callsites, y.test_callsites AS test_callsites,
               y.arg_kinds AS arg_kinds
        ORDER BY s, t, line""",
        {"id": _fid(key)},
    )
    nodes = {r["t"]: r for r in flows}

    # --- 2. which of them now hold a constant (pinned) value
    values: dict[str, bool] = {_fid(key): v}
    blockers: dict[str, list[str]] = {}
    changed = True
    while changed:
        changed = False
        for t, info in nodes.items():
            if t in values:
                continue
            if "ConfigField" in info["tl"]:
                incoming = [r for r in flows if r["t"] == t]
                vals = {values.get(r["s"]) != r["neg"] if r["s"] in values else None for r in incoming}
                if None not in vals and len(vals) == 1:
                    values[t] = vals.pop()
                    changed = True
            elif "Param" in info["tl"]:
                kinds = info["arg_kinds"] or []
                if not kinds:
                    blockers[t] = ["no production call sites found (exported API?)"]
                    continue
                vals = [_value_of(k, values) for k in kinds]
                if all(x is not None for x in vals) and len(set(vals)) == 1:
                    values[t] = vals[0]
                    blockers.pop(t, None)
                    changed = True
                else:
                    blockers[t] = [_describe_source(db, k) for k, x in zip(kinds, vals, strict=False) if x is None]

    # --- 3. branches decided by pinned values
    guards = rows(
        db,
        """
        UNWIND $srcs AS sid
        MATCH (s:Entity {id: sid})-[g:GUARDS]->(b:Branch)-[:IN]->(fn:Function)
        RETURN sid, g.neg AS neg, b.id AS branch, b.file AS file, b.line AS line, b.kind AS kind,
               b.simple AS simple, b.condition AS condition, b.then_start AS ts, b.then_end AS te,
               b.else_start AS es, b.else_end AS ee, fn.id AS fn, fn.name AS fn_name
        ORDER BY file, line, branch, sid""",
        {"srcs": list(values)},
    )
    dead_arms: set[str] = set()
    dead_ranges: dict[str, list[tuple[int, int]]] = {}
    decided_lines: set[tuple[str, int]] = set()  # (fn, line) of conditions that disappear
    steps: list[dict] = []
    dead_lines = 0
    touched_fns: set[str] = set()
    for r in reads:
        text = (
            f"`{r['name']}` only returns this flag: once its callers are inlined, delete it "
            "(or regenerate the file it lives in)."
            if r.get("wrapper")
            else f"Replace `{r['expr']}` with `{str(v).lower()}`."
        )
        steps.append({"kind": "inline_flag", "file": r["file"], "line": r["line"], "fn": r["fn"], "text": text})
        touched_fns.add(r["fn"])
    for t, info in nodes.items():
        if t not in values and "Param" in info["tl"]:
            # the value still arrives as a constant from our side: inline it at the call site
            for r in flows:
                if r["t"] == t and r["s"] in values:
                    val = values[r["s"]] != r["neg"]
                    steps.append(
                        {
                            "kind": "inline_argument",
                            "file": r["file"],
                            "line": r["line"],
                            "fn": r["fn"],
                            "text": f"Pass `{str(val).lower()}` instead of the flag value into "
                            f"`{info['name']}` of `{info['param_fn'].split('::')[-1]}` "
                            f"(the parameter stays: other callers pass {', '.join(blockers.get(t, []))}).",
                        }
                    )
                    touched_fns.add(r["fn"])
    for g in guards:
        val = values[g["sid"]] != g["neg"]
        touched_fns.add(g["fn"])
        if not g["simple"]:
            steps.append(
                {
                    "kind": "simplify_condition",
                    "file": g["file"],
                    "line": g["line"],
                    "fn": g["fn"],
                    "text": f"Condition `{g['condition']}` in `{g['fn_name']}` now has a constant part "
                    f"(= {str(val).lower()}); simplify the boolean expression.",
                }
            )
            continue
        live, dead = ("then", "else") if val else ("else", "then")
        ds, de = (g["es"], g["ee"]) if dead == "else" else (g["ts"], g["te"])
        dead_arms.add(f"{g['branch']}:{dead}")
        decided_lines.add((g["fn"], g["line"]))
        if ds is not None and de is not None and (de > ds or g["kind"] in ("if", "early_return")):
            dead_ranges.setdefault(g["fn"], []).append((ds, de))
        if g["es"] is not None:  # two arms (if/else, ternary, early return): one of them dies
            n = (de - ds + 1) if (de and de > ds) else (1 if g["kind"] in ("if", "early_return") else 0)
            dead_lines += n
            where = f"lines {ds}-{de}" if n > 1 else (f"line {ds}" if n else "the expression")
            head = f"In `{g['fn_name']}`, `{g['condition']}` is always {str(val).lower()}: "
            if g["kind"] == "early_return":
                body = (
                    f"the early return always fires, so everything after it is dead: delete {where} "
                    f"(the function now always takes that exit)."
                    if val
                    else f"the early return never fires: delete the `if` ({where})."
                )
            else:
                body = f"keep the {live} branch, delete the {dead} branch ({where})."
            steps.append(
                {
                    "kind": "remove_branch",
                    "file": g["file"],
                    "line": g["line"],
                    "fn": g["fn"],
                    "dead_start": ds,
                    "dead_end": de,
                    "text": head + body,
                }
            )
        else:
            what = "`&&` guard" if g["kind"] == "and" else "`if`"
            keep = (
                "drop the condition and keep what it guards"
                if g["kind"] == "and"
                else "drop the `if` and keep its body"
            )
            step = {
                "kind": "unwrap_branch",
                "file": g["file"],
                "line": g["line"],
                "fn": g["fn"],
                "text": f"In `{g['fn_name']}`, `{g['condition']}` is always {str(val).lower()}: "
                + (f"{keep}." if val else f"delete the whole {what} (lines {g['ts']}-{g['te']})."),
            }
            if not val and g["ts"]:
                step.update(dead_start=g["ts"], dead_end=g["te"])
            steps.append(step)
            if not val and g["ts"]:
                dead_arms.add(f"{g['branch']}:then")
                dead_lines += g["te"] - g["ts"] + 1
                dead_ranges.setdefault(g["fn"], []).append((g["ts"], g["te"]))

    # --- 4. parameters and config fields that can go
    for t in values:
        info = nodes.get(t)
        if not info:
            continue
        if "Param" in info["tl"]:
            fn_name = info["param_fn"].split("::")[-1]
            steps.append(
                {
                    "kind": "remove_param",
                    "fn": info["param_fn"],
                    "file": info["param_fn"].split("::")[0],
                    "text": f"Remove parameter `{info['name']}` from `{fn_name}` and from its "
                    f"{info['callsites']} call site(s): every caller passes the same constant.",
                }
            )
            touched_fns.add(info["param_fn"])
            callers = rows(
                db,
                "MATCH (c:Function)-[:CALLS]->(:Function {id: $fn}) WHERE NOT c.is_test RETURN DISTINCT c.id AS id",
                {"fn": info["param_fn"]},
            )
            touched_fns.update(c["id"] for c in callers)
        elif "ConfigField" in info["tl"]:
            reads_f = rows(
                db,
                "MATCH (fn:Function)-[r:READS_FIELD]->(:ConfigField {id: $id}) RETURN fn.id AS fn, r.line AS line",
                {"id": t},
            )
            consumed = {(r["fn"], r["line"]) for r in flows if r["s"] == t}
            consumed |= {(g["fn"], g["line"]) for g in guards if g["sid"] == t}
            other = [r for r in reads_f if (r["fn"], r["line"]) not in consumed]
            if other:
                steps.append(
                    {
                        "kind": "keep_field",
                        "text": f"Config field `{info['name']}` is also read elsewhere "
                        f"({', '.join(o['fn'] + ':' + str(o['line']) for o in other)}); "
                        "make it a constant instead of deleting it.",
                    }
                )
            else:
                src = next(r for r in flows if r["t"] == t)
                steps.append(
                    {
                        "kind": "remove_field",
                        "file": src["file"],
                        "line": src["line"],
                        "fn": src["fn"],
                        "text": f"Delete config field `{info['name']}` (set at {src['file']}:{src['line']}) "
                        "and its type declaration: nothing else reads it.",
                    }
                )
                touched_fns.add(src["fn"])

    # --- 5. functions left with no production callers
    orphans: list[dict] = []
    dead_callers: set[str] = set()
    while True:
        cands = rows(
            db,
            """
            MATCH (d:Function)-[dk:CALLS|REFERENCES]->(g:Function)
            WHERE NOT d.is_test AND (d.id IN $dead_callers OR any(a IN dk.arms WHERE a IN $dead_arms))
            WITH DISTINCT g
            MATCH (c:Function)-[k:CALLS|REFERENCES]->(g)
            WHERE NOT c.is_test
            WITH g, collect({caller: c.id, arms: k.arms}) AS calls
            WHERE all(x IN calls WHERE x.caller IN $dead_callers
                      OR any(a IN x.arms WHERE a IN $dead_arms))
            RETURN g.id AS id, g.name AS name, g.file AS file, g.loc AS loc, g.start AS start, g.end AS end
            ORDER BY id""",
            {"dead_callers": list(dead_callers), "dead_arms": list(dead_arms)},
        )
        new = [c for c in cands if c["id"] not in dead_callers]
        if not new:
            break
        for c in new:
            dead_callers.add(c["id"])
            orphans.append(c)
    for o in orphans:
        dead_lines += o["loc"]
        touched_fns.add(o["id"])
        steps.append(
            {
                "kind": "delete_function",
                "file": o["file"],
                "line": o["start"],
                "fn": o["id"],
                "text": f"Delete `{o['name']}` ({o['file']}:{o['start']}-{o['end']}, {o['loc']} lines): "
                "its only callers were in the dead branch.",
            }
        )

    # --- 6. local variables left without a use (the flag value, or a config object read only for the flag)
    orphan_ids = {o["id"] for o in orphans}
    flag_lines = {(r["fn"], r["line"]) for r in reads}
    consumed_reads = {(r["fn"], r["line"]) for r in flows if r["s"] in values and r["s"].startswith("field:")}
    consumed_reads |= {(g["fn"], g["line"]) for g in guards if g["sid"].startswith("field:")}
    field_objs = {
        (r["fn"], r["obj"], r["line"])
        for r in rows(
            db,
            """MATCH (fn:Function)-[r:READS_FIELD]->(f:ConfigField) WHERE f.id IN $fields AND r.obj IS NOT NULL
               RETURN fn.id AS fn, r.obj AS obj, r.line AS line""",
            {"fields": [t for t in values if t.startswith("field:")]},
        )
        if (r["fn"], r["line"]) in consumed_reads
    }
    fn_locals = rows(
        db,
        "UNWIND $fns AS id MATCH (f:Function {id: id}) RETURN f.id AS fn, f.name AS name, f.locals AS locals",
        {"fns": sorted(touched_fns - orphan_ids)},
    )
    for f in fn_locals:
        ranges = dead_ranges.get(f["fn"], [])
        for enc in f["locals"] or []:
            name, rest = enc.split("@", 1)
            decl_s, use_s = rest.split(":", 1)
            decl, uses = int(decl_s), [int(u) for u in use_s.split(",") if u]
            if not uses or any(a <= decl <= b for a, b in ranges):
                continue
            holds_flag = (f["fn"], decl) in flag_lines

            def gone(u: int, f=f, name=name, ranges=ranges, holds_flag=holds_flag) -> bool:
                return (
                    any(a <= u <= b for a, b in ranges)
                    or (f["fn"], name, u) in field_objs
                    or (holds_flag and (f["fn"], u) in decided_lines)
                )

            if all(gone(u) for u in uses):
                dead_lines += 1
                steps.append(
                    {
                        "kind": "remove_local",
                        "file": f["fn"].split("::")[0],
                        "line": decl,
                        "fn": f["fn"],
                        "text": f"In `{f['name']}`, `{name}` (line {decl}) has no use left after the steps above: "
                        "delete its declaration.",
                    }
                )

    # --- 7. tests that pin the old behaviour
    tests = rows(
        db,
        """
        MATCH (t:File)-[m:MENTIONS_FLAG]->(:Flag {id: $id})
        RETURN DISTINCT t.path AS file, 'sets the flag' AS why, m.line AS line
        UNION
        MATCH (t:File)-[:DEFINES]->(:Function)-[k:CALLS]->(g:Function)
        WHERE t.is_test AND g.id IN $orphans
        RETURN DISTINCT t.path AS file, 'calls deleted function ' + g.name AS why, k.line AS line""",
        {"id": _fid(key), "orphans": [o["id"] for o in orphans]},
    )
    by_file: dict[str, list] = {}
    for t in tests:
        by_file.setdefault(t["file"], []).append(t)
    for file, ts in sorted(by_file.items()):
        lines = sorted({t["line"] for t in ts})
        whys = sorted({t["why"] for t in ts})
        steps.append(
            {
                "kind": "update_test",
                "file": file,
                "line": lines[0],
                "text": f"{file} ({'; '.join(whys)} at line {', '.join(map(str, lines))}): delete the cases "
                f"for the {'off' if v else 'on'} path, keep the {'on' if v else 'off'} path.",
            }
        )
    if flag.get("in_service"):
        steps.append({"kind": "delete_flag", "text": f"After merge, delete `{key}` from the flag service."})
    elif flag["status"] != "missing":
        steps.append({"kind": "delete_flag", "text": f"After merge, delete `{key}` from your flag service."})
    else:
        steps.insert(
            0,
            {
                "kind": "note",
                "text": f"`{key}` is missing from the flag service, so code always "
                f"gets its fallback `{str(v).lower()}`.",
            },
        )

    files = sorted({s["file"] for s in steps if s.get("file")})
    owners = rows(
        db,
        "UNWIND $files AS p MATCH (:File {path: p})-[:OWNED_BY]->(t:Team) RETURN DISTINCT t.name AS team ORDER BY team",
        {"files": files},
    )
    chain = rows(
        db,
        """
        MATCH p = (:Flag {id: $id})-[:FLOWS_TO*0..12]->(x)-[:GUARDS]->(b:Branch)-[:IN]->(fn:Function)
        RETURN [n IN nodes(p) | coalesce(n.name, n.key, n.id)] AS path,
               [n IN nodes(p) | labels(n)] AS kinds""",
        {"id": _fid(key)},
    )
    out.update(
        verdict="clean up",
        value=v,
        dead_lines=dead_lines,
        steps=steps,
        files=files,
        owners=[o["team"] for o in owners],
        functions=sorted(touched_fns),
        tests=sorted({t["file"] for t in tests}),
        blockers=[{"param": t, "other_sources": b} for t, b in blockers.items()],
        chain=[
            {"path": c["path"], "kinds": [next(k for k in ks if k != "Entity") for ks in c["kinds"]]} for c in chain
        ],
        orphans=[o["id"] for o in orphans],
    )
    return out


def stale_report(db) -> list[dict]:
    report = []
    for f in flag_overview(db):
        if f["status"] in CLEANABLE:
            p = plan(db, f["key"])
            report.append(
                {
                    "key": f["key"],
                    "status": f["status"],
                    "value": f["value"],
                    "days_unchanged": f["days_unchanged"],
                    "dead_lines": p.get("dead_lines", 0),
                    "files": len(p.get("files", [])),
                    "steps": len(p.get("steps", [])),
                    "owners": p.get("owners", []),
                    "verdict": p["verdict"],
                    "blocked": bool(p.get("blockers")),
                }
            )
    report.sort(key=lambda r: (-r["dead_lines"], r["key"]))
    return report
