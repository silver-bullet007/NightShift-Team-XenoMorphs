/**
 * What the pricing rules promise.
 *
 * These assertions name the keys of the `defaults` map one by one, on purpose: that is what makes
 * them the tests a rename upstream forces somebody to edit.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PRICING_RULES, lineTotal, netTotal, orderTotal } from "../src/pricing.mjs";

/** One order, with whatever lines a case needs. */
const order = (...items) => ({ reference: "SO-0001", items });

describe("the pricing rules", () => {
  it("prices in pounds, to two places", () => {
    assert.equal(PRICING_RULES.defaults.currency, "GBP");
    assert.equal(PRICING_RULES.defaults.roundTo, 2);
  });

  it("charges tax at a fifth", () => {
    assert.equal(PRICING_RULES.defaults.taxPercent, 0.2);
  });
});

describe("pricing one order", () => {
  it("multiplies a line by its quantity", () => {
    assert.equal(lineTotal({ sku: "desk-lamp", quantity: 2 }), 4_800);
  });

  it("refuses a line whose sku is not in the catalogue", () => {
    assert.throws(() => lineTotal({ sku: "nothing-like-it", quantity: 1 }), /unknown sku/);
  });

  it("adds the lines up before tax", () => {
    assert.equal(netTotal(order({ sku: "desk-lamp", quantity: 1 }, { sku: "wool-throw", quantity: 1 })), 7_900);
  });

  it("applies tax to the total", () => {
    const total = orderTotal(order({ sku: "desk-lamp", quantity: 1 }));
    assert.equal(total, Math.round(2_400 * (1 + PRICING_RULES.defaults.taxPercent)));
    assert.equal(total, 2_880);
  });
});
