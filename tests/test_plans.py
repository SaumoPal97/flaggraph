from flaggraph import analysis


def steps(plan, kind):
    return [s for s in plan["steps"] if s["kind"] == kind]


def test_flag_statuses(demo_db):
    status = {f["key"]: f["status"] for f in analysis.flag_overview(demo_db)}
    assert status["one-click-reorder"] == "active"
    assert status["holiday-promo-2026"] == "recent"
    assert status["search-autocomplete"] == "missing"
    assert status["legacy-tax-engine"] == "stale"


def test_kill_switch_deletes_branch_and_orphans(demo_db):
    p = analysis.plan(demo_db, "legacy-tax-engine")
    assert p["value"] is False
    assert p["dead_lines"] == 11
    deleted = {s["fn"].split("::")[-1] for s in steps(p, "delete_function")}
    assert deleted == {"legacyTax", "roundCents"}
    assert p["tests"] == ["tests/tax.test.ts"]
    assert "@acme/tax" in p["owners"]


def test_other_caller_blocks_parameter_removal(demo_db):
    p = analysis.plan(demo_db, "new-checkout-pipeline")
    assert not steps(p, "remove_param")
    assert not steps(p, "remove_branch")
    assert any("replayOrder" in b for blk in p["blockers"] for b in blk["other_sources"])
    assert steps(p, "remove_field")
    assert steps(p, "inline_argument")


def test_value_through_two_parameters(demo_db):
    p = analysis.plan(demo_db, "recommendations-v2")
    removed = {s["text"].split("`")[1] for s in steps(p, "remove_param")}
    assert removed == {"useV2", "useV2Ranking"}
    assert p["chain"][0]["kinds"] == ["Flag", "Param", "Param", "Branch", "Function"]
    assert {s["fn"].split("::")[-1] for s in steps(p, "delete_function")} == {"rankByPopularity"}


def test_live_and_recent_flags_are_kept(demo_db):
    assert analysis.plan(demo_db, "one-click-reorder")["steps"] == []
    assert analysis.plan(demo_db, "holiday-promo-2026")["steps"] == []


def test_assume_plans_a_future_retirement(demo_db):
    p = analysis.plan(demo_db, "one-click-reorder", assume=True)
    assert p["assumed"]
    assert "early return always fires" in steps(p, "remove_branch")[0]["text"]


def test_unreferenced_flag(demo_db):
    p = analysis.plan(demo_db, "old-cart-merge")
    assert p["verdict"] == "no references in the indexed code"


def test_stale_report_is_ranked(demo_db):
    report = analysis.stale_report(demo_db)
    assert report[0]["key"] == "legacy-tax-engine"
    assert [r["dead_lines"] for r in report] == sorted((r["dead_lines"] for r in report), reverse=True)


def test_locals_left_unused_are_planned_for_removal(demo_db):
    p = analysis.plan(demo_db, "new-checkout-pipeline")
    assert [s["text"].split("`")[3] for s in steps(p, "remove_local")] == ["cfg"]
    p = analysis.plan(demo_db, "express-shipping-banner")
    assert [s["text"].split("`")[3] for s in steps(p, "remove_local")] == ["showExpress"]
