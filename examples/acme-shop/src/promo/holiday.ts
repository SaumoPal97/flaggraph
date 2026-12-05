import { flags } from "../flags/client";

// Rolled out to 100% five days ago: too fresh to remove.
export function promoBanner(): string | null {
  return flags.isEnabled("holiday-promo-2026") ? "Holiday sale: 20% off" : null;
}
