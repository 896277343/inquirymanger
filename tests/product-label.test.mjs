import test from "node:test";
import assert from "node:assert/strict";
import { products, productLabel, mailProductLabel } from "../lib/labels.ts";

test("every stored product category has an English display name", () => {
  for (const category of products) {
    assert.match(productLabel(category), /^[\x20-\x7e]+$/);
    assert.notEqual(productLabel(category), category);
  }
});

test("internal catch-all categories use customer-friendly mail wording", () => {
  assert.equal(mailProductLabel("非自营产品"), "the product you inquired about");
  assert.equal(mailProductLabel("其他"), "the product you inquired about");
  assert.equal(mailProductLabel("SF6分析仪"), "SF6 Gas Analyzers");
});
