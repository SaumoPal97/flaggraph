import { processOrder } from "../src/checkout/order";

describe("processOrder", () => {
  it("uses the new pipeline", () => {
    expect(processOrder({ id: "o1", items: [{ sku: "a", qty: 1, price: 5 }] }, true)).toContain("v2");
  });
  it("still supports the legacy pipeline", () => {
    expect(processOrder({ id: "o2", items: [{ sku: "a", qty: 1, price: 5 }] }, false)).toContain("legacy");
  });
});
