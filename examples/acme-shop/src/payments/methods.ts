import { CheckoutConfig, loadConfig } from "../config";

export function availableMethods(cfg: CheckoutConfig): string[] {
  const methods = ["card", "apple_pay"];
  if (cfg.enablePaypal) {
    methods.push("paypal");
  }
  return methods;
}

export function renderPaymentStep(): string {
  const methods = availableMethods(loadConfig());
  return methods.join(" | ");
}
