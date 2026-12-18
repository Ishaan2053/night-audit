import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_FILE, loadConfig } from "../../src/config/load.ts";
import { createDemoRepo, DEMO_REPO } from "../../src/demo/sample.ts";
import { fixtureGh } from "../../src/drill/fixture.ts";
import { isAgentAuthored } from "../../src/git/authorship.ts";
import { openGit } from "../../src/git/command.ts";
import { readCommit } from "../../src/git/history.ts";
import { detectNode } from "../../src/init/detect.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-demo-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the demo's sample repository", () => {
  it("has three commits, pushed to origin/main", async () => {
    const { clone, shas } = await createDemoRepo(dir);
    const git = openGit(clone);
    const subjects = (await git.run(["log", "--format=%s", "main"])).trim().split("\n");
    expect(subjects).toEqual(["feat: page count", "feat: free shipping", "feat: discounts"]);
    expect(shas).toHaveLength(2);
    expect((await git.run(["rev-parse", "HEAD~1", "HEAD"])).trim().split("\n")).toEqual(shas);
    expect((await git.run(["rev-parse", "origin/main"])).trim()).toBe(shas[1]);
    expect((await git.run(["--git-dir", join(dir, "origin.git"), "rev-parse", "main"])).trim()).toBe(shas[1]);
  });

  it("has two commits that an agent wrote", async () => {
    const { clone, shas } = await createDemoRepo(dir);
    const git = openGit(clone);
    for (const sha of shas) expect(isAgentAuthored(await readCommit(git, sha))).toBe(true);
    expect(isAgentAuthored(await readCommit(git, "HEAD~2"))).toBe(false);
  });

  it("ignores a node_modules symlink and what a run writes", async () => {
    const { clone } = await createDemoRepo(dir);
    const modules = join(dir, "modules");
    mkdirSync(modules);
    symlinkSync(modules, join(clone, "node_modules"));
    for (const written of [".nightaudit", "reports"]) {
      mkdirSync(join(clone, written));
      writeFileSync(join(clone, written, "file"), "");
    }
    const git = openGit(clone);
    expect((await git.run(["status", "--porcelain", "--ignored"])).trim().split("\n").sort()).toEqual([
      "!! .nightaudit/",
      "!! node_modules",
      "!! reports/",
    ]);
  });

  it("gets pull requests from a fake GitHub at another URL", async () => {
    const { clone } = await createDemoRepo(dir);
    await openGit(clone).run(["push", "--quiet", "origin", "main:refs/heads/fix"]);
    const gh = fixtureGh(dir, "file:///demo");
    expect(await gh(["pr", "create", "--head", "fix"])).toBe("file:///demo/pull/1\n");
  });

  it("is accepted by loadConfig and detectNode", async () => {
    const { clone } = await createDemoRepo(dir);
    const { config } = loadConfig(join(clone, CONFIG_FILE), {});
    expect(config).toMatchObject({
      repo: DEMO_REPO,
      language: "typescript",
      sonar: { organization: "demo", projectKey: "demo" },
      budgets: { mutationWorkers: 2 },
      report: { html: true, image: false },
    });
    expect(detectNode(clone)).toMatchObject({ language: "typescript", testRunner: "vitest" });
  });
});
