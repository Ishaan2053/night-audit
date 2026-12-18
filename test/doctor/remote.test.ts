import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/doctor.ts";
import { parseConfig } from "../../src/config/schema.ts";
import { runChecks, type Finding } from "../../src/doctor/checks.ts";
import type { LocalProbes } from "../../src/doctor/local.ts";
import { headerValue, remoteChecks, type RemoteDeps } from "../../src/doctor/remote.ts";
import type { Git } from "../../src/git/command.ts";
import { SonarApi } from "../../src/sonar/api.ts";
import { FakeClock } from "../replay/fork.ts";
import { FakeSonar, PROJECT, TOKEN } from "../sonar/fake-sonar.ts";

const HEAD = "c".repeat(40);
const OLD = "d".repeat(40);
const USER_MARKER = "MARKER-user-reply-4711";
const PASSWORD_MARKER = "MARKER-password-0815";
const BADGE_MARKER = "MARKER-badge-token-1234";
const CONFIG_TEXT = `repo: acme/shop\nsonar:\n  organization: acme\n  projectKey: ${PROJECT}\n`;
const config = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: PROJECT } });

interface Run {
  headSha: string;
  status: string;
  conclusion: string;
}

const success: Run = { headSha: HEAD, status: "completed", conclusion: "success" };
const failure: Run = { headSha: HEAD, status: "completed", conclusion: "failure" };

/** A `gh` that answers the read-only commands of doctor. */
class FakeGh {
  /** `X-Oauth-Scopes`; undefined for a fine-grained token, which sends no such header. */
  scopes: string | undefined = "repo, workflow";
  signedIn = true;
  push = true;
  down = false;
  workflows = [
    { id: 1, name: "Night Audit", path: ".github/workflows/nightaudit.yml", state: "active" },
    { id: 2, name: "CI", path: ".github/workflows/ci.yml", state: "active" },
  ];
  /** The runs on main per workflow file name or id, newest first. */
  readonly runs = new Map<string, Run[]>([
    ["nightaudit.yml", [success]],
    ["2", [success]],
  ]);
  readonly calls: (readonly string[])[] = [];

  readonly run = (args: readonly string[]): Promise<string> => {
    this.calls.push(args);
    if (this.down) return Promise.reject(new Error("gh: error connecting to api.github.com"));
    try {
      return Promise.resolve(this.#answer(args));
    } catch (error) {
      return Promise.reject(error as Error);
    }
  };

  #answer(args: readonly string[]): string {
    const key = args.slice(0, 2).join(" ");
    if (key === "api --include") return this.#user();
    if (key === "api repos/acme/shop") return JSON.stringify({ full_name: "acme/shop", permissions: { push: this.push } });
    if (key === "workflow list") return JSON.stringify(this.workflows);
    if (key === "run list" && args.includes("main") && args.includes("acme/shop")) {
      return JSON.stringify(this.runs.get(args[3] ?? "") ?? []);
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  }

  #user(): string {
    if (!this.signedIn) throw new Error(`gh: Bad credentials (HTTP 401) ${USER_MARKER}`);
    const scopes = this.scopes === undefined ? [] : [`X-Oauth-Scopes: ${this.scopes}`];
    const head = ["HTTP/2.0 200 OK", "Content-Type: application/json", ...scopes].join("\r\n");
    return `${head}\r\n\r\n${JSON.stringify({ login: USER_MARKER, name: USER_MARKER })}`;
  }
}

function fakeGit(origin = `https://x-access-token:${PASSWORD_MARKER}@github.com/Acme/Shop.git`, head = HEAD): Git {
  return {
    dir: "/repo",
    run: (args) => {
      if (args.join(" ") === "remote get-url origin") return Promise.resolve(`${origin}\n`);
      if (args[0] === "ls-remote") return Promise.resolve(head === "" ? "" : `${head}\trefs/heads/main\n`);
      return Promise.reject(new Error(`unexpected git ${args.join(" ")}`));
    },
  };
}

let sonar: FakeSonar;
let gh: FakeGh;
let git: Git;
beforeEach(async () => {
  sonar = new FakeSonar();
  await sonar.start();
  sonar.main = [HEAD, OLD];
  sonar.component = { key: PROJECT, autoscanEnabled: false, badgeToken: BADGE_MARKER };
  sonar.user = { isLoggedIn: true, login: USER_MARKER };
  gh = new FakeGh();
  git = fakeGit();
});
afterEach(() => sonar.stop());

function api(token = TOKEN): SonarApi {
  return new SonarApi({ token, clock: new FakeClock(), baseUrl: sonar.url, requestTimeoutMs: 5_000 });
}

function deps(overrides: Partial<RemoteDeps> = {}): RemoteDeps {
  return { gh: gh.run, git, sonar: api(), ...overrides };
}

async function findings(overrides: Partial<RemoteDeps> = {}): Promise<Finding[]> {
  return runChecks(remoteChecks(config, deps(overrides)));
}

async function finding(name: string, overrides?: Partial<RemoteDeps>): Promise<Finding> {
  // Only this check runs, so that the failures queued in FakeSonar reach it.
  const [found] = await runChecks(remoteChecks(config, deps(overrides)).filter((check) => check.name === name));
  if (found === undefined) throw new Error(`no finding ${name}`);
  return found;
}

describe("remote checks", () => {
  it("are all ok when everything is in order", async () => {
    expect((await findings()).filter(({ status }) => status !== "ok")).toEqual([]);
  });

  it("leave out SonarQube without a usable token", async () => {
    const names = (await findings({ sonar: undefined })).map(({ name }) => name);
    expect(names).toEqual(["GitHub sign-in", "GitHub push", "origin", "Night Audit workflow", "other workflows"]);
  });
});

describe("GitHub sign-in", () => {
  it("is ok with the repo scope", async () => {
    expect(await finding("GitHub sign-in")).toMatchObject({ status: "ok", detail: "signed in, 'repo' scope" });
  });

  it("fails without the repo scope", async () => {
    gh.scopes = "read:org, workflow";
    expect(await finding("GitHub sign-in")).toMatchObject({ status: "fail", detail: "the token has no 'repo' scope" });
  });

  it("skips the scopes of a fine-grained token", async () => {
    gh.scopes = undefined;
    expect(await finding("GitHub sign-in")).toMatchObject({ status: "ok", detail: expect.stringContaining("fine-grained") as string });
  });

  it("fails when gh is not signed in, without its reply", async () => {
    gh.signedIn = false;
    const found = await finding("GitHub sign-in");
    expect(found).toMatchObject({ status: "fail", fix: expect.stringContaining("gh auth login") as string });
    expect(JSON.stringify(found)).not.toContain(USER_MARKER);
  });

  it("reads a header without regard to case", () => {
    expect(headerValue("HTTP/2.0 200 OK\nx-oauth-scopes: repo\n\n{}", "X-Oauth-Scopes")).toBe("repo");
    expect(headerValue("HTTP/2.0 200 OK\n\n{\"x-oauth-scopes:\": 1}", "X-Oauth-Scopes")).toBeUndefined();
  });
});

describe("GitHub push", () => {
  it("fails when the reply is not JSON", async () => {
    const garbled = (args: readonly string[]) => (args[0] === "api" ? Promise.resolve("<html>") : gh.run(args));
    expect(await finding("GitHub push", { gh: garbled })).toMatchObject({ status: "fail" });
  });

  it("is ok with push permission and fails without", async () => {
    expect(await finding("GitHub push")).toMatchObject({ status: "ok" });
    gh.push = false;
    expect(await finding("GitHub push")).toMatchObject({ status: "fail", detail: "no push permission on acme/shop", fix: expect.any(String) as string });
  });
});

describe("origin", () => {
  it("is ok for the configured repo in any case, and never shows the URL", async () => {
    const found = await finding("origin");
    expect(found).toMatchObject({ status: "ok", detail: "origin is acme/shop" });
    expect(JSON.stringify(found)).not.toContain(PASSWORD_MARKER);
  });

  it("fails for another repo without showing the URL", async () => {
    const found = await finding("origin", { git: fakeGit(`https://u:${PASSWORD_MARKER}@github.com/acme/other.git`) });
    expect(found).toMatchObject({ status: "fail", detail: "origin is not acme/shop", fix: expect.stringContaining("set-url") as string });
    expect(JSON.stringify(found)).not.toContain(PASSWORD_MARKER);
  });

  it("fails without a remote origin", async () => {
    const none: Git = { dir: "/repo", run: () => Promise.reject(new Error("error: No such remote 'origin'")) };
    expect(await finding("origin", { git: none })).toMatchObject({ status: "fail", detail: "this repository has no remote 'origin'" });
  });

  it("fails for a remote that is not on GitHub", async () => {
    expect(await finding("origin", { git: fakeGit("https://gitlab.com/acme/shop.git") })).toMatchObject({ status: "fail" });
  });
});

describe("Night Audit workflow", () => {
  it("is ok when its last run on main succeeded", async () => {
    expect(await finding("Night Audit workflow")).toMatchObject({ status: "ok" });
  });

  it.each([
    ["failed", [failure], "ended 'failure'"],
    ["is running", [{ headSha: HEAD, status: "in_progress", conclusion: "" }], "is running"],
    ["never ran", [], "has not run yet"],
  ])("warns when it %s", async (_, runs, detail) => {
    gh.runs.set("nightaudit.yml", runs);
    expect(await finding("Night Audit workflow")).toMatchObject({ status: "warn", detail: expect.stringContaining(detail) as string, fix: expect.any(String) as string });
  });

  it("is skipped when there is no such workflow", async () => {
    gh.workflows = gh.workflows.filter(({ id }) => id !== 1);
    expect(await finding("Night Audit workflow")).toMatchObject({ status: "ok", detail: expect.stringContaining("another workflow scans") as string });
    expect(gh.calls.some((args) => args.includes("nightaudit.yml"))).toBe(false);
  });

  it("asks for the list of workflows once", async () => {
    await findings();
    expect(gh.calls.filter((args) => args[0] === "workflow")).toHaveLength(1);
  });
});

describe("other workflows", () => {
  it("warns about an active workflow that fails on main, with a fix", async () => {
    gh.runs.set("2", [failure]);
    expect(await finding("other workflows")).toMatchObject({
      status: "warn",
      detail: "failing on main: CI (.github/workflows/ci.yml)",
      fix: expect.stringContaining("gh workflow disable 2 -R acme/shop") as string,
    });
  });

  it("names requiredChecks as the other way out", async () => {
    gh.runs.set("2", [failure]);
    expect(await finding("other workflows")).toMatchObject({ fix: expect.stringContaining("requiredChecks in nightaudit.yml") as string });
  });

  it("ignores disabled workflows, running ones and Night Audit's own", async () => {
    gh.runs.set("nightaudit.yml", [failure]);
    gh.runs.set("2", [{ headSha: HEAD, status: "queued", conclusion: "" }]);
    gh.workflows.push({ id: 3, name: "Old", path: ".github/workflows/old.yml", state: "disabled_manually" });
    gh.runs.set("3", [failure]);
    expect(await finding("other workflows")).toMatchObject({ status: "ok" });
  });
});

describe("SonarQube token", () => {
  it("is ok only when logged in, and never shows the user", async () => {
    const found = await finding("SonarQube token");
    expect(found).toMatchObject({ status: "ok" });
    expect(JSON.stringify(found)).not.toContain(USER_MARKER);
  });

  it("fails on a rejected token", async () => {
    expect(await finding("SonarQube token", { sonar: api("wrong-token") })).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("HTTP 401") as string,
      fix: expect.stringContaining("SONAR_TOKEN") as string,
    });
  });

  it("fails when SonarQube has a problem", async () => {
    sonar.failures.push({ status: 503 });
    expect(await finding("SonarQube token")).toMatchObject({ status: "fail", detail: expect.stringContaining("HTTP 503") as string });
  });

  it("fails when SonarQube does not log in", async () => {
    sonar.user = { isLoggedIn: false };
    expect(await finding("SonarQube token")).toMatchObject({ status: "fail", fix: expect.any(String) as string });
  });
});

describe("SonarQube project", () => {
  it("is ok without automatic analysis, and never shows the badge token", async () => {
    const all = await findings();
    expect(all.find(({ name }) => name === "SonarQube project")).toMatchObject({ status: "ok" });
    expect(JSON.stringify(all)).not.toContain(BADGE_MARKER);
  });

  it("fails with automatic analysis on", async () => {
    sonar.component = { key: PROJECT, autoscanEnabled: true, badgeToken: BADGE_MARKER };
    const found = await finding("SonarQube project");
    expect(found).toMatchObject({ status: "fail", fix: expect.stringContaining("Automatic Analysis") as string });
    expect(JSON.stringify(found)).not.toContain(BADGE_MARKER);
  });

  it("fails when the project is missing", async () => {
    const other = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_gone" } });
    const all = await runChecks(remoteChecks(other, deps()));
    expect(all.find(({ name }) => name === "SonarQube project")).toMatchObject({ status: "fail", detail: "project acme_gone not found" });
  });

  it("warns on any other answer of the internal API", async () => {
    sonar.component = { key: PROJECT, badgeToken: BADGE_MARKER };
    expect(await finding("SonarQube project")).toMatchObject({ status: "warn" });
    sonar.failures.push({ status: 500 });
    expect(await finding("SonarQube project")).toMatchObject({ status: "warn", detail: expect.stringContaining("HTTP 500") as string });
  });
});

describe("SonarQube analysis", () => {
  it("is ok when the head of main is analysed and warns when not", async () => {
    expect(await finding("SonarQube analysis")).toMatchObject({ status: "ok" });
    sonar.main = [OLD];
    expect(await finding("SonarQube analysis")).toMatchObject({ status: "warn", detail: `no analysis of the head of main (${HEAD.slice(0, 7)})` });
  });

  it("warns when origin has no main branch", async () => {
    expect(await finding("SonarQube analysis", { git: fakeGit(undefined, "") })).toMatchObject({ status: "warn" });
  });
});

describe("quality gate", () => {
  it.each([
    ["OK", "ok"],
    ["ERROR", "warn"],
    ["NONE", "warn"],
  ])("with status %s is %s", async (status, expected) => {
    sonar.gate = { status, conditions: [] };
    expect(await finding("quality gate")).toMatchObject({ status: expected });
  });
});

describe("runDoctor with remote checks", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "doctor-remote-"));
    writeFileSync(join(dir, "nightaudit.yml"), CONFIG_TEXT);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const probes: LocalProbes = {
    rename: () => Promise.resolve(),
    freeDisk: () => Promise.resolve(10 * 1024 ** 3),
    memory: () => 8 * 1024 ** 3,
    findProgram: (name) => `/usr/bin/${name}`,
    isIgnored: () => Promise.resolve(true),
    isAlive: () => false,
    nodeVersion: "22.18.0",
    readText: () => undefined,
  };

  async function doctor(remote: RemoteDeps) {
    const out: string[] = [];
    const output = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
    const code = await runDoctor(dir, { SONAR_TOKEN: TOKEN }, output, { probes, remote: () => remote, tirion: () => undefined });
    return { code, out };
  }

  it("gives a wrong token, a missing push permission and a failing workflow each a line with a fix", async () => {
    gh.push = false;
    gh.runs.set("2", [failure]);
    const { code, out } = await doctor(deps({ sonar: api("wrong-token") }));
    expect(code).toBe(1);
    for (const name of ["SonarQube token", "GitHub push", "other workflows"]) {
      const index = out.findIndex((line) => line.includes(`${name}:`));
      expect(index).toBeGreaterThanOrEqual(0);
      expect(out[index + 1]).toMatch(/^ +fix: /);
    }
  });

  it("still prints SonarQube when GitHub is down", async () => {
    gh.down = true;
    const { out } = await doctor(deps());
    expect(out.find((line) => line.includes("GitHub push:"))).toMatch(/^FAIL/);
    expect(out.find((line) => line.includes("quality gate:"))).toMatch(/^OK/);
    expect(out.find((line) => line.includes("SonarQube token:"))).toMatch(/^OK/);
  });

  it("never prints the user, the badge token or a password in the remote URL", async () => {
    const { out } = await doctor(deps({ git: fakeGit(`https://u:${PASSWORD_MARKER}@github.com/acme/other.git`) }));
    const text = out.join("\n");
    expect(text).toContain("origin is not acme/shop");
    for (const marker of [USER_MARKER, BADGE_MARKER, PASSWORD_MARKER]) expect(text).not.toContain(marker);
  });

  it("leaves the remote checks out with an invalid config", async () => {
    writeFileSync(join(dir, "nightaudit.yml"), "repo: [\n");
    const { out } = await doctor(deps());
    expect(out.join("\n")).not.toContain("GitHub push");
  });
});
