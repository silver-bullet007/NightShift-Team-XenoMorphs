/**
 * What the catalogue promises its callers.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CATALOGUE, priceOf, productOf, weightOf } from "../src/catalog.mjs";

describe("the catalogue", () => {
  it("knows every sku an order can name", () => {
    assert.deepEqual(Object.keys(CATALOGUE).sort(), ["desk-lamp", "oak-stool", "wool-throw"]);
  });

  it("hands back the product behind a sku", () => {
    assert.equal(productOf("oak-stool").name, "Oak stool");
    assert.equal(productOf("nothing-like-it"), undefined);
  });
});

describe("priceOf", () => {
  it("gives one sku's price in pence", () => {
    assert.equal(priceOf("desk-lamp"), 2_400);
  });

  it("refuses a sku the catalogue does not hold", () => {
    assert.throws(() => priceOf("nothing-like-it"), /unknown sku/);
  });
});

describe("weightOf", () => {
  it("adds the weight of every line", () => {
    assert.equal(weightOf([{ sku: "oak-stool", quantity: 1 }, { sku: "desk-lamp", quantity: 2 }]), 6_000);
  });

  it("counts an unknown sku as weightless rather than failing a shipment", () => {
    assert.equal(weightOf([{ sku: "nothing-like-it", quantity: 3 }]), 0);
  });
});
