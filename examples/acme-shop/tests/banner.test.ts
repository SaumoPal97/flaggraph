import { shippingBanner } from "../src/ui/banner";
import { setFlagsForTest } from "../src/flags/client";

it("shows express shipping when enabled", () => {
  setFlagsForTest({ "express-shipping-banner": true });
  expect(shippingBanner()).toContain("express");
});
