import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "../../src/git/command.ts";
import { findPython } from "../../src/git/executable.ts";

const HELPER = join(import.meta.dirname, "../../scripts/py_changed_functions.py");

const SOURCE = `import os

LIMIT = 10


def first(a):
    return a + 1


@cached
@logged
async def second(a):
    def inner(b):
        return b

    return inner(a)


class Cart:
    size = 3

    def total(self):
        return self.size

    @staticmethod
    def empty():
        return Cart()

    class Item:
        def price(self):
            return 1
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-helper-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function changedFunctions(path: string, ranges: [start: number, end: number][], source = SOURCE): Promise<unknown> {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), source);
  const input = join(dir, "input.json");
  writeFileSync(input, JSON.stringify([{ path, ranges: ranges.map(([start, end]) => ({ start, end })) }]));
  return JSON.parse(await runCommand(findPython(), [HELPER, input], { label: "helper", timeoutMs: 20_000, cwd: dir }));
}

// Needs python3, but no packages.
describe("py_changed_functions.py", () => {
  it.each<[string, [number, number][], object[]]>([
    ["a line in a function", [[7, 7]], [{ name: "shop.cart.x_first", start: 6, end: 7 }]],
    ["a decorator", [[10, 10]], [{ name: "shop.cart.x_second", start: 10, end: 16 }]],
    ["a nested function", [[14, 14]], [{ name: "shop.cart.x_second", start: 10, end: 16 }]],
    ["a method", [[23, 23]], [{ name: "shop.cart.xǁCartǁtotal", start: 22, end: 23 }]],
    ["a static method", [[27, 27]], [{ name: "shop.cart.xǁCartǁempty", start: 25, end: 27 }]],
    ["code outside of functions", [[1, 5], [17, 21], [24, 24]], []],
    ["a nested class, which mutmut leaves alone", [[29, 31]], []],
    [
      "a range over several functions, each once",
      [[1, 11], [12, 12]],
      [
        { name: "shop.cart.x_first", start: 6, end: 7 },
        { name: "shop.cart.x_second", start: 10, end: 16 },
      ],
    ],
  ])("maps %s", async (_label, ranges, functions) => {
    await expect(changedFunctions("shop/cart.py", ranges)).resolves.toEqual([{ path: "shop/cart.py", functions }]);
  });

  it.each([
    ["src/shop/cart.py", "shop.cart"],
    ["src/shop/__init__.py", "shop"],
    ["lib/shop/cart.py", "lib.shop.cart"],
    ["cart.py", "cart"],
  ])("names the module of %s %s", async (path, module) => {
    const functions = [{ name: `${module}.x_f`, start: 1, end: 2 }];
    await expect(changedFunctions(path, [[2, 2]], "def f():\n    return 1\n")).resolves.toEqual([{ path, functions }]);
  });

  it("fails on a syntax error", async () => {
    await expect(changedFunctions("a.py", [[1, 1]], "def f(:\n")).rejects.toThrow("SyntaxError");
  });
});
