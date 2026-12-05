import { calculateTax } from "../src/tax/calculate";
import { setFlagsForTest } from "../src/flags/client";

describe("calculateTax", () => {
  it("legacy engine rounds per order", () => {
    setFlagsForTest({ "legacy-tax-engine": true });
    expect(calculateTax({ id: "o1", items: [{ sku: "a", qty: 2, price: 10 }] })).toBe(1.65);
  });
  it("v2 engine", () => {
    setFlagsForTest({ "legacy-tax-engine": false });
    expect(calculateTax({ id: "o1", items: [{ sku: "a", qty: 2, price: 10 }] })).toBe(1.65);
  });
});
