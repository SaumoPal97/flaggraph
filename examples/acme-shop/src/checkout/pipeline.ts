export interface Order {
  id: string;
  items: { sku: string; qty: number; price: number }[];
}

export function newPipeline(order: Order): string {
  validateOrder(order);
  return `processed ${order.id} via pipeline v2`;
}

export function legacyPipeline(order: Order): string {
  // Old synchronous path: inventory lock + manual fraud check.
  lockInventory(order);
  manualFraudCheck(order);
  return `processed ${order.id} via legacy pipeline`;
}

function validateOrder(order: Order): void {
  if (order.items.length === 0) throw new Error("empty order");
}

function lockInventory(order: Order): void {
  for (const item of order.items) {
    console.log(`locking ${item.sku}`);
  }
}

function manualFraudCheck(order: Order): void {
  console.log(`fraud check ${order.id}`);
}
