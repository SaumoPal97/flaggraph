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
