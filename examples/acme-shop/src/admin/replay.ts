import { Order } from "../checkout/pipeline";
import { processOrder } from "../checkout/order";

// Support tool: re-run a failed order. Ops can force the legacy path.
// This second caller does NOT pass the flag, so processOrder's parameter
// cannot simply be deleted when the flag is cleaned up.
export function replayOrder(order: Order, forceLegacy: boolean): string {
  return processOrder(order, !forceLegacy);
}
