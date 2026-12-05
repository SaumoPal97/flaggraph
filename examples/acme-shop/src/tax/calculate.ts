import { flags } from "../flags/client";
import { Order } from "../checkout/pipeline";

export function calculateTax(order: Order): number {
  if (flags.isEnabled("legacy-tax-engine")) {
    return legacyTax(order);
  }
  return taxV2(order);
}

function legacyTax(order: Order): number {
  let total = 0;
  for (const item of order.items) total += item.price * item.qty;
  return roundCents(total * 0.0825);
}

function taxV2(order: Order): number {
  const subtotal = order.items.reduce((s, i) => s + i.price * i.qty, 0);
  return Math.round(subtotal * 0.0825 * 100) / 100;
}

function roundCents(n: number): number {
  return Math.round(n * 100) / 100;
}
