/**
 * The invoice a priced order turns into.
 *
 * Every pricing rule the invoice needs is checked by name before it is used, so a rule that was
 * renamed or dropped upstream fails here saying *which* rule is missing — rather than quietly
 * invoicing a customer `NaN`. That error is what the incident watcher reads out of the run log.
 */
import { PRICING_RULES, orderTotal } from "./pricing.mjs";

/** The rules an invoice cannot be built without. */
const REQUIRED_RULES = Object.freeze(["currency", "taxPercent", "symbol"]);

/** Pence as the money a customer reads. */
const money = (pence, currency) => `${currency} ${(pence / 100).toFixed(2)}`;

/**
 * Build the invoice for one order.
 *
 * @param order the order to invoice.
 * @param rules the money rules; the frozen defaults unless a caller pins its own.
 * @returns the invoice: its reference, its line count, its total in pence and that total formatted.
 */
export function buildInvoice(order, rules = PRICING_RULES.defaults) {
  const missing = REQUIRED_RULES.filter((rule) => rules[rule] === undefined);
  if (missing.length > 0) {
    throw new Error(`pricing rule ${missing.join(", ")} is missing from the defaults`);
  }
  const total = orderTotal(order, rules);
  return {
    reference: order.reference,
    lines: order.items.length,
    total,
    formatted: money(total, rules.currency)
  };
}
