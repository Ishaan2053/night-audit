import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../../src/cli/parser.ts";
import { parseConfig } from "../../src/config/schema.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DOCS = ["README.md", "docs/GUIDE.md", "docs/DEMO.md", "docs/SUBMISSION.md"];

function read(path: string): string {
  return readFileSync(resolve(ROOT, path), "utf8");
}

const readme = read("README.md");
/** The README and the guide it links to, which hold the reference. */
const userDocs = `${readme}\n${read("docs/GUIDE.md")}`;

/** Anchors of the headings of a Markdown file, as GitHub makes them. */
function anchors(text: string): Set<string> {
  const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)].map((match) => match[1] ?? "");
  return new Set(headings.map((heading) => heading.toLowerCase().replaceAll(/[^\w\- ]/g, "").replaceAll(" ", "-")));
}

/** Dotted paths of every leaf of a config; lists are leaves. */
function flatten(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => flatten(child, prefix === "" ? key : `${prefix}.${key}`));
}

/** Targets of Markdown links that are neither URLs nor anchors of the same file. */
function relativeLinks(text: string): string[] {
  const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1] ?? "");
  return targets.filter((target) => !/^[a-z]+:/i.test(target) && !target.startsWith("#"));
}

describe("README.md", () => {
  it.each(Object.keys(COMMANDS))("names the command %s", (name) => {
    expect(readme).toContain(`nightaudit ${name}`);
  });

  it.each(
    Object.entries(COMMANDS).flatMap(([name, spec]) => {
      const flags: readonly string[] = "flags" in spec ? spec.flags : [];
      return [...spec.options, ...flags].map((option) => [name, option]);
    }),
  )("names the option of %s: --%s", (_name, option) => {
    expect(userDocs).toContain(`--${option}`);
  });

  it.each(
    Object.entries(COMMANDS).flatMap(([name, spec]) => {
      const actions: readonly string[] = "actions" in spec ? spec.actions : [];
      return actions.map((action) => `nightaudit ${name} ${action}`);
    }),
  )("names %s", (usage) => {
    expect(userDocs).toContain(usage);
  });

  it("names exactly four agents that ask a model", () => {
    const section = readme.split("## Six stages, four agents")[1]?.split("\n## ")[0] ?? "";
    const agents = [...section.matchAll(/^\| [^|]+ \(`([\w-]+)`\) \|/gm)].map((match) => match[1]);
    expect(agents).toEqual(["analyst", "triage", "reviewer", "repair-brief"]);
    expect(readme).not.toContain("three agents");
    expect(readme).not.toContain("six agents");
    expect(readme).not.toContain("The Fixer asks a");
  });

  // `tirion.model` has no default, so it is set here to be found.
  const config = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" }, tirion: { model: "sonnet" } });
  it.each(flatten(config))("documents the config key %s", (key) => {
    expect(userDocs).toContain(`\`${key}\``);
  });

  it("fits its first screen into 70 lines and the whole into 400", () => {
    const lines = readme.split("\n");
    expect(lines.findIndex((line) => line.startsWith("## "))).toBeLessThan(70);
    expect(lines.length).toBeLessThanOrEqual(401);
  });
});

describe.each(DOCS)("links in %s", (path) => {
  const links = relativeLinks(read(path));

  it("has relative links", () => {
    expect(links.length).toBeGreaterThan(0);
  });

  it("points every relative link to an existing file", () => {
    const missing = links.filter((link) => {
      const file = link.split("#")[0] ?? "";
      return !existsSync(resolve(ROOT, dirname(path), decodeURIComponent(file)));
    });
    expect(missing).toEqual([]);
  });

  it("points every anchor of README.md or GUIDE.md to a heading there", () => {
    const targets = [...read(path).matchAll(/\]\(([^)\s]*#[^)\s]+)\)/g)].map((match) => match[1] ?? "");
    const broken = targets.filter((target) => {
      if (/^[a-z]+:/i.test(target)) return false;
      const [file = "", anchor = ""] = target.split("#");
      const doc = file === "" ? path : resolve(dirname(resolve(ROOT, path)), file).slice(ROOT.length);
      if (!["README.md", "docs/GUIDE.md"].includes(doc)) return false;
      return !anchors(read(doc)).has(anchor);
    });
    expect(broken).toEqual([]);
  });
});
