import { expect, it } from "vitest";
import { discounted } from "../src/price.ts";

it("applies the discount", () => {
  expect(discounted(200, 10)).toBe(180);
});
