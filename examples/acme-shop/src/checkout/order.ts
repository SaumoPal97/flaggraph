import { loadConfig } from "../config";
import { Order, newPipeline, legacyPipeline } from "./pipeline";
import { calculateTax } from "../tax/calculate";

// The example from Uber's AutoClean post: the flag value travels
// config -> struct field -> call argument -> function parameter -> branch.
export function handleOrder(order: Order): string {
  const cfg = loadConfig();
  const tax = calculateTax(order);
  console.log(`tax ${tax}`);
  return processOrder(order, cfg.useNewPipeline);
}

export function processOrder(order: Order, useNewPipeline: boolean): string {
  if (useNewPipeline) {
    return newPipeline(order);
  } else {
    return legacyPipeline(order);
  }
}
