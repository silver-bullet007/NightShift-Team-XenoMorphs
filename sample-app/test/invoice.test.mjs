/**
 * What an invoice promises, and what it refuses to guess at.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildInvoice } from "../src/invoice.mjs";
import { PRICING_RULES } from "../src/pricing.mjs";

/** One order, with whatever lines a case needs. */
const order = (...items) => ({ reference: "SO-4401", items });

describe("building an invoice", () => {
  it("carries the order's reference and line count", () => {
    const invoice = buildInvoice(order({ sku: "desk-lamp", quantity: 2 }));
    assert.equal(invoice.reference, "SO-4401");
    assert.equal(invoice.lines, 1);
  });

  it("formats the total as money a customer can read", () => {
    const invoice = buildInvoice(order({ sku: "desk-lamp", quantity: 2 }));
    assert.equal(invoice.total, 5_760);
    assert.equal(invoice.formatted, "GBP 57.60");
  });

  it("prices with the frozen defaults when a caller pins nothing", () => {
    const pinned = buildInvoice(order({ sku: "wool-throw", quantity: 1 }), PRICING_RULES.defaults);
    const implied = buildInvoice(order({ sku: "wool-throw", quantity: 1 }));
    assert.deepEqual(pinned, implied);
  });
});

describe("an invoice whose pricing rules are incomplete", () => {
  it("names the rule that is missing instead of invoicing NaN", () => {
    const { taxPercent, ...withoutTax } = PRICING_RULES.defaults;
    assert.ok(taxPercent !== undefined, "the defaults are expected to carry a tax rate");
    assert.throws(() => buildInvoice(order({ sku: "desk-lamp", quantity: 1 }), withoutTax), /taxPercent is missing/);
  });

  it("names every missing rule at once", () => {
    assert.throws(() => buildInvoice(order({ sku: "desk-lamp", quantity: 1 }), {}), /currency, taxPercent/);
  });
});
