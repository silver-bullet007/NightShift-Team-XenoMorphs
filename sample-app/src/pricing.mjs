/**
 * How an order's items turn into money.
 *
 * The rules live in one frozen `defaults` map, which is deliberately the shape a unit test asserts
 * against key by key: renaming a key here is the kind of change that forces the test to be edited,
 * and that is the work the test-mender agent exists for.
 */
import { productOf } from "./catalog.mjs";

/** The money rules an order is priced under. */
export const PRICING_RULES = Object.freeze({
  name: "pricing",
  defaults: {
    currency: "GBP",
    taxPercent: 20,
    roundTo: 2,
    giftWrapPence: 250,
    symbol: "GBP"
  }
});

/** One line of an order, in pence, before tax. */
export function lineTotal(item) {
  const product = productOf(item.sku);
  if (product === undefined) throw new Error(`unknown sku: ${item.sku}`);
  return product.pence * item.quantity;
}

/** An order's net total, in pence, before tax. */
export function netTotal(order) {
  return order.items.reduce((pence, item) => pence + lineTotal(item), 0);
}

/**
 * An order's total, in pence, with tax applied.
 *
 * @param order the order to price.
 * @param rules the money rules; the frozen defaults unless a caller pins its own.
 */
export function orderTotal(order, rules = PRICING_RULES.defaults, shippingPence = 0) {
  return Math.round(netTotal(order) * (1 + rules.taxPercent / 100)) + shippingPence;
}
