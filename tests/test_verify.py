from conftest import index

from flaggraph.verify import verify

CLEAN_TAX = """import { Order } from "../checkout/pipeline";

export function calculateTax(order: Order): number {
  return taxV2(order);
}

function taxV2(order: Order): number {
  const subtotal = order.items.reduce((s, i) => s + i.price * i.qty, 0);
  return Math.round(subtotal * 0.0825 * 100) / 100;
}
"""
CLEAN_TEST = """import { calculateTax } from "../src/tax/calculate";

it("v2 engine", () => {
  expect(calculateTax({ id: "o1", items: [{ sku: "a", qty: 2, price: 10 }] })).toBe(1.65);
});
"""


def checks(result):
    return {c["check"]: c["severity"] for c in result["checks"]}


def test_correct_cleanup_passes(demo_copy, demo_db, tmp_path):
    (demo_copy / "src/tax/calculate.ts").write_text(CLEAN_TAX)
    (demo_copy / "tests/tax.test.ts").write_text(CLEAN_TEST)
    after = index(demo_copy, tmp_path, "after.rl")
    res = verify(demo_db, after, demo_copy, "legacy-tax-engine")
    assert res["passed"], res
    assert set(checks(res).values()) == {"ok"}


def test_sloppy_cleanup_fails(demo_copy, demo_db, tmp_path):
    sloppy = (
        CLEAN_TAX.replace(
            "  return taxV2(order);", "  if (false) {\n    return legacyTax(order);\n  }\n  return taxV2(order);"
        )
        + "\nfunction legacyTax(order: Order): number {\n  return 0;\n}\n"
    )
    (demo_copy / "src/tax/calculate.ts").write_text(sloppy)
    (demo_copy / "tests/tax.test.ts").write_text(CLEAN_TEST)
    (demo_copy / "src/ui/banner.ts").write_text('export function shippingBanner(): string {\n  return "x";\n}\n')
    after = index(demo_copy, tmp_path, "after.rl")
    res = verify(demo_db, after, demo_copy, "legacy-tax-engine")
    c = checks(res)
    assert not res["passed"]
    assert c["other_flags_intact"] == "fail"
    assert c["stays_in_scope"] == "fail"
    assert c["no_constant_branches"] == "fail"
    assert c["planned_deletions"] == "warn"


def test_unused_local_after_inlining_fails(demo_copy, demo_db, tmp_path):
    """What a real agent run left behind: the flag inlined, but `const cfg = loadConfig();` kept."""
    config = (demo_copy / "src/config.ts").read_text()
    config = config.replace("  useNewPipeline: boolean;\n", "").replace(
        '    useNewPipeline: flags.isEnabled("new-checkout-pipeline", false),\n', ""
    )
    (demo_copy / "src/config.ts").write_text(config)
    order = (demo_copy / "src/checkout/order.ts").read_text()
    (demo_copy / "src/checkout/order.ts").write_text(
        order.replace("processOrder(order, cfg.useNewPipeline)", "processOrder(order, true)")
    )
    res = verify(demo_db, index(demo_copy, tmp_path, "after.rl"), demo_copy, "new-checkout-pipeline")
    assert checks(res)["no_unused_locals"] == "fail"
    assert "handleOrder.cfg" in next(c["detail"] for c in res["checks"] if c["check"] == "no_unused_locals")
    # and removing the declaration fixes it
    fixed = (demo_copy / "src/checkout/order.ts").read_text().replace("  const cfg = loadConfig();\n", "")
    (demo_copy / "src/checkout/order.ts").write_text(fixed.replace('import { loadConfig } from "../config";\n', ""))
    res = verify(demo_db, index(demo_copy, tmp_path, "after2.rl"), demo_copy, "new-checkout-pipeline")
    assert res["passed"], res


def test_rename_is_not_out_of_scope(demo_copy, demo_db, tmp_path):
    """Dropping a flag wrapper and renaming the new implementation into its place is in scope."""
    tax = (demo_copy / "src/tax/calculate.ts").read_text()
    (demo_copy / "src/tax/calculate.ts").write_text(
        tax + "\nexport function unrelatedHelper(n: number): number {\n  return n * 2;\n}\n"
    )
    before = index(demo_copy, tmp_path, "before2.rl")
    (demo_copy / "src/tax/calculate.ts").write_text(
        tax + "\nexport function renamedHelper(n: number): number {\n  return n * 2;\n}\n"
    )
    res = verify(before, index(demo_copy, tmp_path, "after3.rl"), demo_copy, "legacy-tax-engine")
    scope = next(c for c in res["checks"] if c["check"] == "stays_in_scope")
    assert scope["ok"] and "1 renamed" in scope["detail"]
