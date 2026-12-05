"""Check a cleanup by comparing the graph before and after it.

Uber's CodeCourt runs one LLM reviewer per correctness property. Several of
those properties are graph questions, so here they are deterministic queries:

  flag_removed         no code or test still reads or mentions the flag
  other_flags_intact   every other flag is read exactly as often as before (no intent drift)
  stays_in_scope       every changed or deleted function is inside the flag's blast radius
  no_new_functions     cleanup only removes or simplifies code
  no_constant_params   no parameter left that every caller sets to the same literal
  no_constant_branches no `if (true)` / `false ? a : b` left behind
  no_new_orphans       no function lost all its callers without being deleted
  no_unused_locals     no variable the cleanup made useless is left declared
  planned_deletions    functions the plan said would die are actually gone
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path

from .analysis import plan
from .store import rows


def _fns(db) -> dict[str, dict]:
    return {
        r["id"]: r
        for r in rows(
            db,
            "MATCH (f:Function) WHERE NOT f.is_module "
            "RETURN f.id AS id, f.body_hash AS h, f.is_test AS test, "
            "f.exported AS exported, f.file AS file",
        )
    }


def _reads(db) -> dict[str, int]:
    return {
        r["key"]: r["n"]
        for r in rows(db, "MATCH (:Function)-[r:READS_FLAG]->(f:Flag) RETURN f.key AS key, count(r) AS n")
    }


def _prod_callers(db) -> dict[str, int]:
    return {
        r["id"]: r["n"]
        for r in rows(
            db,
            "MATCH (c:Function)-[:CALLS|REFERENCES]->(g:Function) WHERE NOT c.is_test "
            "RETURN g.id AS id, count(DISTINCT c) AS n",
        )
    }


def verify(before_db, after_db, after_repo: str | Path | None, key: str, assume: bool | None = None) -> dict:
    """Compare two graphs. `after_repo` is kept for callers; every check reads the graphs only.
    `assume`: the value the flag was retired at, for flags whose state is not known (code-only)."""
    p = plan(before_db, key, assume=assume)
    allowed = set(p.get("functions", [])) | set(p.get("orphans", []))
    allowed_test_files = set(p.get("tests", []))
    checks = []

    def check(name, ok, detail, severity="fail"):
        checks.append({"check": name, "ok": ok, "severity": "ok" if ok else severity, "detail": detail})

    # 1. the flag is gone
    left = rows(
        after_db,
        """MATCH (x)-[r:READS_FLAG|MENTIONS_FLAG]->(:Flag {key: $k})
                             RETURN coalesce(x.id, x.path) AS where, r.line AS line""",
        {"k": key},
    )
    check(
        "flag_removed",
        not left,
        "no references left"
        if not left
        else "still referenced: " + ", ".join(f"{x['where']}:{x['line']}" for x in left),
    )

    # 2. other flags untouched
    rb, ra = _reads(before_db), _reads(after_db)
    drift = [
        f"{k}: {rb.get(k, 0)} -> {ra.get(k, 0)} reads"
        for k in sorted(set(rb) | set(ra))
        if k != key and rb.get(k, 0) != ra.get(k, 0)
    ]
    check("other_flags_intact", not drift, "all other flags read as before" if not drift else "; ".join(drift))

    # 3. changes stay inside the blast radius
    fb, fa = _fns(before_db), _fns(after_db)
    changed = [i for i in fb if i in fa and fb[i]["h"] != fa[i]["h"]]
    deleted = [i for i in fb if i not in fa]
    # a function whose body reappears unchanged under another name was renamed, not deleted
    # (NewEditChange -> EditChange once the flag wrapper is gone)
    after_hashes = {fa[i]["h"] for i in fa if i not in fb or fb[i]["h"] != fa[i]["h"]}
    renamed = [i for i in deleted if fb[i]["h"] in after_hashes]
    out_of_scope = [
        i
        for i in changed + deleted
        if i not in allowed and i not in renamed and not (fb[i]["test"] and fb[i]["file"] in allowed_test_files)
    ]
    renames = f", {len(renamed)} renamed" if renamed else ""
    check(
        "stays_in_scope",
        not out_of_scope,
        f"{len(changed)} changed, {len(deleted) - len(renamed)} deleted{renames}, all inside the blast radius"
        if not out_of_scope
        else "changed outside the flag's blast radius: " + ", ".join(out_of_scope),
    )

    # 4. no additions
    added = [i for i in fa if i not in fb]
    check("no_new_functions", not added, "nothing added" if not added else "new functions: " + ", ".join(added))

    # 5. propagation finished: no parameter that is always the same literal
    const_params = rows(
        after_db,
        """
        MATCH (p:Param) WHERE p.callsites > 0
          AND (all(k IN p.arg_kinds WHERE k = 'lit:true') OR all(k IN p.arg_kinds WHERE k = 'lit:false'))
        RETURN p.fn AS fn, p.name AS name, p.arg_kinds[0] AS value""",
    )
    check(
        "no_constant_params",
        not const_params,
        "no parameter is always passed the same literal"
        if not const_params
        else "; ".join(f"{c['fn'].split('::')[-1]}({c['name']}) is always {c['value'][4:]}" for c in const_params),
    )

    # 6. no constant condition introduced in the files the plan touches (pre-existing ones are not the cleanup's)
    touched = sorted({s["file"] for s in p.get("steps", []) if s.get("file")})

    def _const_lines(db) -> dict[str, list[str]]:
        q = "UNWIND $files AS p MATCH (f:File {path: p}) RETURN f.path AS path, f.const_lines AS lines"
        return {r["path"]: r["lines"] or [] for r in rows(db, q, {"files": touched})}

    cb_lines, ca_lines = _const_lines(before_db), _const_lines(after_db)
    hits = [
        f"{f}: {line}"
        for f in touched
        for line in sorted((Counter(ca_lines.get(f, [])) - Counter(cb_lines.get(f, []))).elements())
    ]
    check("no_constant_branches", not hits, "no constant conditions left" if not hits else "; ".join(hits))

    # 7. nothing newly orphaned that was not deleted
    cb, ca = _prod_callers(before_db), _prod_callers(after_db)
    new_orphans = [i for i in fa if not fa[i]["test"] and cb.get(i, 0) > 0 and ca.get(i, 0) == 0]
    check(
        "no_new_orphans",
        not new_orphans,
        "every remaining function still has its callers"
        if not new_orphans
        else "lost all callers but still present: " + ", ".join(new_orphans),
    )

    # 8. no local variable left without a use
    def _local_uses(db) -> dict[tuple[str, str], int]:
        out = {}
        for r in rows(db, "MATCH (f:Function) WHERE f.locals IS NOT NULL RETURN f.id AS id, f.locals AS locals"):
            for enc in r["locals"]:
                name, rest = enc.split("@", 1)
                out[(r["id"], name)] = len([u for u in rest.split(":", 1)[1].split(",") if u])
        return out

    lb, la = _local_uses(before_db), _local_uses(after_db)
    unused = [f"{fid.split('::')[-1]}.{name}" for (fid, name), n in la.items() if n == 0 and lb.get((fid, name), 0) > 0]
    check(
        "no_unused_locals",
        not unused,
        "no variable left without a use" if not unused else "declared but no longer used: " + ", ".join(unused),
    )

    # 9. the plan's deletions happened
    still = [o for o in p.get("orphans", []) if o in fa]
    check(
        "planned_deletions",
        not still,
        "all planned deletions done" if not still else "expected to be deleted: " + ", ".join(still),
        severity="warn",
    )

    return {
        "flag": key,
        "value": p.get("value"),
        "passed": all(c["ok"] or c["severity"] == "warn" for c in checks),
        "checks": checks,
    }
