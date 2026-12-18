import { CONFIG_FILE } from "../config/load.ts";
import { createClone, writeIn, type FixtureCommit } from "../drill/fixture.ts";

/** The `repo` of the sample's config. It is not on GitHub. */
export const DEMO_REPO = "example/demo";

const CO_AUTHOR = "Co-authored-by: Claude Code <noreply@anthropic.com>";

const CONFIG = `repo: ${DEMO_REPO}
language: typescript
sonar:
  organization: demo
  projectKey: demo
budgets:
  mutationWorkers: 2
report:
  html: true
  image: false
`;

// No trailing slash on `node_modules`: the demo puts a symlink there, which `node_modules/` does not match.
const GITIGNORE = `node_modules
.nightaudit
reports
`;

const PACKAGE = `{
  "name": "demo",
  "private": true,
  "type": "module",
  "scripts": { "test": "vitest run" },
  "devDependencies": { "vitest": "^5.1.2" }
}
`;

const PRICE = `/** The price after a discount of \`percent\`, rounded to cents. */
export function discounted(price: number, percent: number): number {
  if (percent < 0 || percent > 100) throw new RangeError("percent must be between 0 and 100");
  return Math.round(price * (100 - percent)) / 100;
}
`;

const PRICE_TEST = `import { expect, test } from "vitest";
import { discounted } from "../src/price.ts";

test("a discount lowers the price", () => {
  expect(discounted(80, 25)).toBe(60);
});

test("no discount keeps the price and a full one makes it free", () => {
  expect(discounted(19.99, 0)).toBe(19.99);
  expect(discounted(19.99, 100)).toBe(0);
});

test("a discount outside 0 to 100 is refused", () => {
  expect(() => discounted(10, -1)).toThrow(RangeError);
  expect(() => discounted(10, 101)).toThrow(RangeError);
});
`;

const SHIPPING = `/** Orders of 50 or more ship free. */
export function shipsFree(total: number): boolean {
  return total >= 50;
}
`;

const SHIPPING_TEST = `import { expect, test } from "vitest";
import { shipsFree } from "../src/shipping.ts";

test("a big order ships free", () => {
  expect(shipsFree(80)).toBe(true);
});

test("a small order does not", () => {
  expect(shipsFree(10)).toBe(false);
});
`;

const PAGES = `/** How many pages \`items\` fill with \`perPage\` on each page. */
export function pageCount(items: number, perPage: number): number {
  return Math.floor(items / perPage) + 1;
}
`;

const PAGES_TEST = `import { expect, test } from "vitest";
import { pageCount } from "../src/pages.ts";

test("there is a page", () => {
  expect(pageCount(25, 10)).toBeGreaterThan(0);
});
`;

/** The commits of the sample: a well tested one, then two by an agent with weak tests. */
const DEMO_COMMITS: readonly FixtureCommit[] = [
  {
    message: "feat: discounts",
    files: {
      [CONFIG_FILE]: CONFIG,
      ".gitignore": GITIGNORE,
      "package.json": PACKAGE,
      "src/price.ts": PRICE,
      "test/price.test.ts": PRICE_TEST,
    },
  },
  {
    message: `feat: free shipping\n\n${CO_AUTHOR}`,
    files: { "src/shipping.ts": SHIPPING, "test/shipping.test.ts": SHIPPING_TEST },
  },
  {
    message: `feat: page count\n\n${CO_AUTHOR}`,
    files: { "src/pages.ts": PAGES, "test/pages.test.ts": PAGES_TEST },
  },
];

/** The sample repository: where it is and the commits to audit. */
export interface DemoRepo {
  clone: string;
  /** The two commits written by an agent, oldest first. */
  shas: string[];
}

/** Creates the sample repository in `<dir>/clone`, pushed to a bare `origin` in `dir`. No network. */
export async function createDemoRepo(dir: string): Promise<DemoRepo> {
  const git = await createClone(dir, { name: "Demo Developer", email: "developer@example.com" });
  const shas: string[] = [];
  for (const { message, files } of DEMO_COMMITS) {
    for (const [path, text] of Object.entries(files)) writeIn(git.dir, path, text);
    await git.run(["add", "--all"]);
    await git.run(["commit", "--quiet", "--no-gpg-sign", "--message", message]);
    shas.push((await git.run(["rev-parse", "HEAD"])).trim());
  }
  await git.run(["push", "--quiet", "origin", "main"]);
  return { clone: git.dir, shas: shas.slice(-2) };
}
