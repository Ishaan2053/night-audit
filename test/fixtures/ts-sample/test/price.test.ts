import { expect, it } from "vitest";
import { discounted, shipsFree } from "../src/price.ts";

it("applies the discount", () => {
  expect(discounted(200, 10)).toBe(180);
});

// Weak on purpose: without a test for exactly 50, the mutant `total > 50` survives.
it("ships large orders for free", () => {
  expect(shipsFree(80)).toBe(true);
  expect(shipsFree(10)).toBe(false);
});
