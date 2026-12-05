import { flags } from "../flags/client";

// Live A/B test at 50%: must NOT be cleaned up.
export function reorderButton(orderId: string): string | null {
  if (flags.isEnabled("one-click-reorder")) {
    return `<button data-order="${orderId}">Buy again</button>`;
  }
  return null;
}
