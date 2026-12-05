import { flags } from "./flags/client";

export interface CheckoutConfig {
  useNewPipeline: boolean;
  enablePaypal: boolean;
  currency: string;
}

// Flag values are read once at startup and carried around in a config struct.
export function loadConfig(): CheckoutConfig {
  return {
    useNewPipeline: flags.isEnabled("new-checkout-pipeline", false),
    enablePaypal: flags.isEnabled("paypal-wallet", false),
    currency: "USD",
  };
}
