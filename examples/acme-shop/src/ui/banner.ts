import { flags } from "../flags/client";

export function shippingBanner(): string {
  const showExpress = flags.isEnabled("express-shipping-banner");
  return showExpress ? "Free express shipping on orders over $50" : "Free standard shipping";
}
