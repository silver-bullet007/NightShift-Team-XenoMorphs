/**
 * The products the shop sells, and what each one costs before tax.
 *
 * This is the demo workload the night shift works on: a small, real program that developers push
 * changes to during the day. Nothing in `sample-app/` is part of the agents themselves — it is the
 * codebase they document, whose tests they mend, and whose failures they triage.
 */

/** The catalogue, keyed by the SKU an order line names. */
export const CATALOGUE = Object.freeze({
  "desk-lamp": { name: "Desk lamp", pence: 2_400, weightGrams: 900 },
  "oak-stool": { name: "Oak stool", pence: 8_900, weightGrams: 4_200 },
  "wool-throw": { name: "Wool throw", pence: 5_500, weightGrams: 1_100 }
});

/** One product, or `undefined` when the SKU is not in the catalogue. */
export const productOf = (sku) => CATALOGUE[sku];

/** The weight of an order's items, in grams. */
export function orderWeightGrams(items) {
  return items.reduce((grams, item) => grams + (productOf(item.sku)?.weightGrams ?? 0) * item.quantity, 0);
}
