import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { acquireLock } from "../../src/ledger/lock.ts";
import { TempRepo } from "../git/temp-repo.ts";

const SCRIPT = resolve("scripts/reset-forks.sh");
const SONAR_TOKEN = "fake-sonar-token";
const GITHUB_TOKEN = "fake-github-token";

// Both fakes log their arguments. Git is real. Workflow ids: 101 is ours, 103 exists only while the
// main branch has its file, 104 is off from the start. A CI run shows up on the second look.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
echo "gh $*" >>"$WORLD/calls"
name=ufo
[[ "$*" != *humanize* ]] || name=humanize
[[ "$*" != *pathe* ]] || name=pathe
fork="$WORLD/github.com/Jane/$name.git"
case "$*" in
  "api user"*) echo Jane ;;
  *.parent.full_name*) cat "$WORLD/$name.parent" ;;
  *actions/workflows/nightaudit.yml/runs*)
    sha="\${2##*=}"
    pushed="$(grep -c "^[0-9a-f]* $sha " "$fork/logs/refs/heads/main" || true)"
    seen="$(cat "$WORLD/$name.seen" 2>/dev/null || echo 0)"
    echo "$pushed" >"$WORLD/$name.seen"
    [[ $seen == 0 ]] || echo "$(cat "$WORLD/conclusion") https://github.com/run/$seen" ;;
  "pr list"*)
    echo '[{"number":7,"headRefName":"nightaudit/abc","isCrossRepository":false},
      {"number":8,"headRefName":"feature","isCrossRepository":false},
      {"number":9,"headRefName":"nightaudit/abc","isCrossRepository":true}]' | jq -r "\${@: -1}" ;;
  "workflow list"*)
    id=100
    for file in nightaudit ci release old; do
      id=$((id + 1))
      state=active
      [[ ! -e "$WORLD/$name-$id.off" && $file != old ]] || state=disabled_manually
      [[ $file != release ]] || git --git-dir "$fork" cat-file -e main:.github/workflows/release.yml 2>/dev/null || continue
      echo '{"id":'$id',"path":".github/workflows/'$file'.yml","state":"'$state'"}'
    done | jq -s . | jq -r "\${@: -1}" ;;
  "workflow disable"*) touch "$WORLD/$name-$3.off" ;;
esac
`;
const FAKE_CURL = `#!/usr/bin/env bash
set -euo pipefail
cat >/dev/null
echo "curl $*" >>"$WORLD/calls"
url="\${@: -1}"
name="\${url#*project=jane_}"
sha="$(git --git-dir "$WORLD/github.com/Jane/\${name%%&*}.git" rev-parse main)"
echo '{"analyses":[{"revision":"'"$sha"'"}]}'
`;

interface Fork {
  /** The bare repository that stands for GitHub. */
  remote: string;
  clone: string;
  base: string;
  /** `main` before the reset. */
  old: string;
}

let world: string;
let upstreams: TempRepo[];
let ufo: Fork;
let humanize: Fork;
let pathe: Fork;

function environment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${join(world, "bin")}${delimiter}${process.env["PATH"] ?? ""}`,
    WORLD: world,
    FORKS_DIR: join(world, "forks"),
    POLL_SECONDS: "0",
    GITHUB_TOKEN,
    SONAR_TOKEN,
    SONAR_ORGANIZATION: "jane",
    GIT_AUTHOR_NAME: "Jane",
    GIT_AUTHOR_EMAIL: "jane@example.com",
    GIT_COMMITTER_NAME: "Jane",
    GIT_COMMITTER_EMAIL: "jane@example.com",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${join(world, "github.com")}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
  };
}

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10_000, env: environment() }).trim();

function commitFile(dir: string, path: string, message: string): string {
  writeFileSync(join(dir, path), message);
  git(dir, "add", "--force", path);
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}

/** A fork as a night leaves it: a setup commit and a fix on `main`, fix branches, a ledger and a report. */
function makeFork(upstream: string, files: Record<string, string>): Fork {
  const name = upstream.replace(/^.*\//, "");
  const repo = new TempRepo();
  upstreams.push(repo);
  for (const [path, contents] of Object.entries(files)) repo.write(path, contents);
  repo.write(".github/workflows/release.yml", "on: push\n");
  const base = repo.commit("first");
  repo.run("rm", "--quiet", ".github/workflows/release.yml");
  repo.commit("second");
  repo.run("clone", "--quiet", "--bare", repo.dir, join(world, "github.com", `${upstream}.git`));

  const remote = join(world, "github.com/Jane", `${name}.git`);
  const clone = join(world, "forks", name);
  repo.run("clone", "--quiet", "--bare", repo.dir, remote);
  git(remote, "config", "core.logAllRefUpdates", "true");
  execFileSync("git", ["clone", "--quiet", `https://github.com/Jane/${name}.git`, clone], { env: environment() });
  // As in TempFork: borrowed objects need no move on a push, which some sandboxes refuse.
  writeFileSync(join(remote, "objects/info/alternates"), `${join(clone, ".git/objects")}\n`);
  writeFileSync(join(world, `${name}.parent`), `${upstream}\n`);

  commitFile(clone, "nightaudit.yml", "old setup");
  const old = commitFile(clone, "fix.txt", "a merged fix");
  git(clone, "branch", "nightaudit/abc");
  git(clone, "push", "-q", "origin", "main", "nightaudit/abc");
  mkdirSync(join(clone, ".nightaudit/tools"), { recursive: true });
  mkdirSync(join(clone, "reports"));
  writeFileSync(join(clone, ".nightaudit/tools/stryker"), "");
  writeFileSync(join(clone, ".nightaudit/ledger.jsonl"), "the ledger");
  acquireLock(join(clone, ".nightaudit/ledger.jsonl"))();
  writeFileSync(join(clone, "reports/2026-12-17.md"), "the report");
  return { remote, clone, base, old };
}

beforeEach(() => {
  world = mkdtempSync(join(tmpdir(), "nightaudit-reset-"));
  upstreams = [];
  mkdirSync(join(world, "bin"));
  writeFileSync(join(world, "bin/gh"), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(world, "bin/curl"), FAKE_CURL, { mode: 0o755 });
  writeFileSync(join(world, "calls"), "");
  writeFileSync(join(world, "conclusion"), "success");
  ufo = makeFork("unjs/ufo", { "package.json": JSON.stringify({ devDependencies: { vitest: "4" } }) });
  humanize = makeFork("python-humanize/humanize", { "pytest.ini": "[pytest]\n" });
  pathe = makeFork("unjs/pathe", { "package.json": JSON.stringify({ devDependencies: { vitest: "4" } }) });
});
afterEach(() => {
  for (const repo of upstreams) repo.remove();
  rmSync(world, { recursive: true, force: true });
});

function reset(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(SCRIPT, args, {
    encoding: "utf8",
    timeout: 25_000,
    env: { ...environment(), UFO_BASE: ufo.base, HUMANIZE_BASE: humanize.base, PATHE_BASE: pathe.base },
  });
}

/** Runs the script, expects it to succeed and returns its output. */
function resetOk(...args: string[]): string {
  const { status, stdout, stderr } = reset(...args);
  expect(status, stderr).toBe(0);
  return stdout;
}

const calls = () => readFileSync(join(world, "calls"), "utf8");
const refs = (dir: string) => git(dir, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) => !/^\.git(\/|$)/.test(path)).sort();
const archives = (fork: Fork) => readdirSync(join(fork.clone, ".nightaudit-archive"));

it("moves every fork back and archives what was there", () => {
  const output = resetOk("--yes");

  for (const [name, { remote, clone, base, old }] of Object.entries({ ufo, humanize, pathe })) {
    const head = git(remote, "rev-parse", "main");
    expect(git(remote, "rev-parse", "main^@")).toBe(base);
    expect(git(remote, "rev-parse", "nightaudit-base")).toBe(head);
    expect(refs(remote)).toMatch(new RegExp(`refs/heads/archive-\\d{4}-\\d\\d-\\d\\d-${old.slice(0, 7)} ${old}`));
    expect(refs(remote)).not.toContain("nightaudit/");
    const config = git(remote, "show", "main:nightaudit.yml");
    expect(config).toContain(`projectKey: jane_${name}\n`);
    expect(config).toContain("\n  model: claude-plan #");

    expect(refs(clone)).toBe(`refs/heads/main ${head}`);
    expect(git(clone, "status", "--porcelain")).toBe("");
    expect(git(clone, "worktree", "list").split("\n")).toHaveLength(1);
    expect(existsSync(join(clone, "fix.txt"))).toBe(false);
    expect(existsSync(join(clone, "reports"))).toBe(false);
    expect(readdirSync(join(clone, ".nightaudit"))).toEqual(["tools"]);
    const archive = join(clone, ".nightaudit-archive", archives({ remote, clone, base, old })[0] ?? "");
    expect(readFileSync(join(archive, ".nightaudit/ledger.jsonl"), "utf8")).toBe("the ledger");
    expect(readFileSync(join(archive, "reports/2026-12-17.md"), "utf8")).toBe("the report");
    expect(output).toContain(`replay --upstream upstream/main --from ${base} `);
  }
  expect(output.indexOf(" run ")).toBeLessThan(output.indexOf(" replay "));

  expect(calls().match(/workflow disable .*/g)).toEqual([
    "workflow disable 102 --repo Jane/ufo",
    "workflow disable 103 --repo Jane/ufo",
    "workflow disable 102 --repo Jane/humanize",
    "workflow disable 103 --repo Jane/humanize",
    "workflow disable 102 --repo Jane/pathe",
    "workflow disable 103 --repo Jane/pathe",
  ]);
  expect(calls().match(/pr close .*/g)).toEqual([
    "pr close 7 --repo Jane/ufo",
    "pr close 7 --repo Jane/humanize",
    "pr close 7 --repo Jane/pathe",
  ]);
  expect(calls()).not.toContain(SONAR_TOKEN);
  expect(calls()).not.toContain(GITHUB_TOKEN);
});

it("changes no ref the second time, and a retake gets the same commit", () => {
  resetOk("--yes", "--only", "ufo");
  const { remote, clone } = ufo;
  const after = refs(remote);
  const head = git(remote, "rev-parse", "main");

  resetOk("--yes", "--only", "ufo");
  expect(refs(remote)).toBe(after);
  expect(refs(clone)).toBe(`refs/heads/main ${head}`);
  expect(archives(ufo)).toHaveLength(1);
  expect(readFileSync(join(clone, ".git/info/exclude"), "utf8").match(/^reports\/$/gm)).toHaveLength(1);

  const replayed = commitFile(clone, "replayed.txt", "replayed");
  git(clone, "push", "-q", "origin", "main");
  writeFileSync(join(world, "calls"), "");
  resetOk("--yes", "--only", "ufo");
  expect(git(remote, "rev-parse", "main")).toBe(head);
  expect(refs(remote)).toContain(` ${replayed}`);
  // Before the push, then the earlier run of this commit, which does not count, then the new one.
  expect(calls().match(/head_sha=/g)).toHaveLength(3);

  expect(refs(humanize.remote)).toContain(`refs/heads/main ${humanize.old}`);
});

it("resets only pathe with --only pathe", () => {
  const output = resetOk("--yes", "--only", "pathe");

  expect(git(pathe.remote, "rev-parse", "main^@")).toBe(pathe.base);
  expect(output).toContain(`replay --upstream upstream/main --from ${pathe.base} `);
  expect(refs(ufo.remote)).toContain(`refs/heads/main ${ufo.old}`);
  expect(refs(humanize.remote)).toContain(`refs/heads/main ${humanize.old}`);
  expect(calls()).not.toMatch(/Jane\/(ufo|humanize)/);
  expect(calls().match(/workflow disable .*/g)).toEqual([
    "workflow disable 102 --repo Jane/pathe",
    "workflow disable 103 --repo Jane/pathe",
  ]);
});

it("only prints with --dry-run", () => {
  const state = () => [refs(ufo.remote), refs(ufo.clone), filesIn(ufo.clone), git(ufo.clone, "status", "--porcelain")];
  const before = state();
  const exclude = readFileSync(join(ufo.clone, ".git/info/exclude"), "utf8");

  const output = resetOk("--dry-run", "--only", "ufo");

  expect(state()).toEqual(before);
  expect(readFileSync(join(ufo.clone, ".git/info/exclude"), "utf8")).toBe(exclude);
  expect(calls()).not.toMatch(/workflow disable|pr close|head_sha|curl/);
  expect(output).toContain(`with agents.model claude-plan`);
  expect(output).toContain(`--force-with-lease=main:${ufo.old} origin <setup commit>:refs/heads/main`);
  expect(output).toContain("would run: gh pr close 7 --repo Jane/ufo");
  expect(output).toContain("would run: gh workflow disable 102 --repo Jane/ufo");
});

/** Expects the script to stop with this message before it changes anything. */
function expectStop(message: string): void {
  const before = [refs(ufo.remote), refs(ufo.clone), filesIn(ufo.clone)];
  const { status, stderr } = reset("--yes", "--only", "ufo");
  expect(stderr).toContain(message);
  expect(status).toBe(1);
  expect([refs(ufo.remote), refs(ufo.clone), filesIn(ufo.clone)]).toEqual(before);
  expect(calls()).not.toMatch(/workflow disable|pr close/);
}

it("stops for a wrong parent", () => {
  writeFileSync(join(world, "ufo.parent"), "someone/else\n");
  expectStop("Jane/ufo exists but is not a fork of unjs/ufo");
});

it("stops while a run or a replay holds its ledger", () => {
  for (const name of ["ledger.jsonl", "replay.jsonl"]) {
    const ledger = join(ufo.clone, ".nightaudit", name);
    writeFileSync(ledger, "");
    const release = acquireLock(ledger);
    try {
      expectStop(`is using the ledger ${ledger}`);
    } finally {
      release();
    }
  }
});

it("stops for work in the clone that would be lost", () => {
  writeFileSync(join(ufo.clone, "fix.txt"), "changed");
  expectStop("has uncommitted changes");
  commitFile(ufo.clone, "fix.txt", "not pushed");
  expectStop("has commits that are not on the fork");
});

it("stops when nightaudit-base starts somewhere else", () => {
  git(ufo.clone, "push", "-q", "origin", `${ufo.old}:refs/heads/nightaudit-base`);
  expectStop("the parent of nightaudit-base is not");
});

it("fails when CI does not pass", () => {
  writeFileSync(join(world, "conclusion"), "failure");
  const { status, stderr } = reset("--yes", "--only", "ufo");
  expect(status).toBe(1);
  expect(stderr).toContain("CI of Jane/ufo did not pass: failure https://github.com/run/1");
});

it("does nothing without --yes or with options it does not know", () => {
  for (const args of [[], ["--only", "ufo"], ["--yes", "--dry-run"], ["--yes", "--only", "other"], ["--yes", "--force"]]) {
    const { status, stderr } = reset(...args);
    expect(status).toBe(2);
    expect(stderr).toContain("Usage:");
  }
  expect(calls()).toBe("");
});
