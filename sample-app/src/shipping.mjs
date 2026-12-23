/**
 * What it costs to ship an order, and how fast.
 */
import { orderWeightGrams } from "./catalog.mjs";

/** The shipping rules an order is charged under. */
export const SHIPPING_RULES = Object.freeze({
  name: "shipping",
  defaults: {
    standardPence: 395,
    expressPence: 895,
    freeOverPence: 7_500,
    expressMaxGrams: 5_000
  }
});

/** Whether an order is light enough to go express. */
export function canGoExpress(order) {
  return orderWeightGrams(order.items) <= SHIPPING_RULES.defaults.expressMaxGrams;
}

/**
 * What shipping one order costs, in pence.
 *
 * @param order the order to ship.
 * @param options `express` asks for the faster service, which a heavy order cannot have.
 * @param netPence the order's net total, which decides whether shipping is free.
 */
export function shippingPence(order, { express = false } = {}, netPence = 0) {
  const rules = SHIPPING_RULES.defaults;
  if (netPence >= rules.freeOverPence) return 0;
  return express && canGoExpress(order) ? rules.expressPence : rules.standardPence;
}
