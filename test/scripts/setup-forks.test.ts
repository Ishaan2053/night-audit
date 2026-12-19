import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TempRepo } from "../git/temp-repo.ts";

const SCRIPT = resolve("scripts/setup-forks.sh");
const TOKEN = "fake-sonar-token";

// Both fakes log their arguments. `gh` makes a fork by cloning, so git itself is real.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
echo "gh $*" >>"$WORLD/calls"
case "$*" in
  "api user"*) echo Jane ;;
  "repo fork"*)
    fork="$WORLD/github.com/Jane/\${3#*/}.git"
    git clone -q --bare "$WORLD/github.com/$3.git" "$fork"
    # As in TempFork: borrowed objects need no move on a push, which some sandboxes refuse.
    echo "$FORKS_DIR/\${3#*/}/.git/objects" >"$fork/objects/info/alternates" ;;
  "secret set"*) cat >"$WORLD/secret" ;;
  *actions/workflows*) echo "success https://github.com/run/1" ;;
  *.parent.full_name*)
    name="\${2##*/}"
    [[ -d "$WORLD/github.com/Jane/$name.git" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    case $name in ufo | pathe) echo "unjs/$name" ;; *) echo python-humanize/humanize ;; esac ;;
esac
`;
const FAKE_CURL = `#!/usr/bin/env bash
set -euo pipefail
cat >/dev/null
url="\${@: -1}"
echo "curl $*" >>"$WORLD/calls"
key="\${url##*=}"
case "$url" in
  *projects/search*) if [[ -f "$WORLD/$key" ]]; then echo '{"components":[{}]}'; else echo '{"components":[]}'; fi ;;
  *projects/create*) key="\${url#*&project=}"; touch "$WORLD/\${key%%&*}" ;;
  *project_branches/list*)
    sha="$(git --git-dir "$WORLD/github.com/Jane/\${key#*_}.git" rev-parse main)"
    echo '{"branches":[{"isMain":true,"name":"main","commit":{"sha":"'"$sha"'"}}]}' ;;
  *project_status*)
    if grep -q "run rerun" "$WORLD/calls"; then status=OK; else status=NONE; fi
    echo '{"projectStatus":{"status":"'$status'"}}' ;;
esac
`;

let world: string;
let upstreams: TempRepo[];
let fix: string;
let beforeFix: string;
let patheFix: string;
let beforePatheFix: string;

function publish(repo: TempRepo, name: string): void {
  repo.run("clone", "--quiet", "--bare", repo.dir, join(world, "github.com", `${name}.git`));
}

beforeEach(() => {
  world = mkdtempSync(join(tmpdir(), "nightaudit-forks-"));
  mkdirSync(join(world, "bin"));
  writeFileSync(join(world, "bin/gh"), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(world, "bin/curl"), FAKE_CURL, { mode: 0o755 });
  const [ufo, humanize, pathe] = [new TempRepo(), new TempRepo(), new TempRepo()];
  upstreams = [ufo, humanize, pathe];
  ufo.write("package.json", JSON.stringify({ devDependencies: { vitest: "4" } }));
  beforeFix = ufo.commit("first");
  fix = ufo.commit("fix");
  ufo.commit("release");
  publish(ufo, "unjs/ufo");
  humanize.write("pytest.ini", "[pytest]\n");
  humanize.commit("first");
  publish(humanize, "python-humanize/humanize");
  pathe.write("package.json", JSON.stringify({ devDependencies: { vitest: "4" } }));
  pathe.write("src/index.ts", "export {};\n");
  beforePatheFix = pathe.commit("first");
  patheFix = pathe.commit("fix");
  pathe.commit("later");
  publish(pathe, "unjs/pathe");
});
afterEach(() => {
  for (const repo of upstreams) repo.remove();
  rmSync(world, { recursive: true, force: true });
});

function environment(): NodeJS.ProcessEnv {
  return {
      ...process.env,
      PATH: `${join(world, "bin")}${delimiter}${process.env["PATH"] ?? ""}`,
      WORLD: world,
      FORKS_DIR: join(world, "forks"),
      POLL_SECONDS: "0",
      UFO_FIX: fix,
      PATHE_FIX: patheFix,
      GITHUB_TOKEN: "fake-github-token",
      SONAR_TOKEN: TOKEN,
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

function runScript(...args: string[]): string {
  return execFileSync(SCRIPT, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 25_000,
    env: environment(),
  });
}

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10_000 }).trim();

it("sets up every fork, and a second run keeps what was pushed since", () => {
  const ufo = join(world, "github.com/Jane/ufo.git");
  const first = runScript();

  expect(first).toContain(`\`${git(ufo, "rev-parse", "main")}\` | [success](https://github.com/run/1) | OK |`);
  expect(git(ufo, "rev-parse", "main^")).toBe(beforeFix);
  expect(git(ufo, "show", "main:nightaudit.yml")).toContain("projectKey: jane_ufo\n");
  expect(git(ufo, "show", "main:sonar-project.properties")).toContain("sonar.projectKey=jane_ufo\n");
  expect(git(join(world, "github.com/Jane/humanize.git"), "rev-list", "--count", "main")).toBe("2");
  const pathe = join(world, "github.com/Jane/pathe.git");
  expect(git(pathe, "rev-parse", "main^")).toBe(beforePatheFix);
  const patheConfig = git(pathe, "show", "main:nightaudit.yml");
  expect(patheConfig).toContain("projectKey: jane_pathe\n");
  expect(patheConfig).toContain("\n  model: claude-plan #");
  expect(git(pathe, "show", "main:.github/workflows/nightaudit.yml")).toMatch(/- run: \S+ (--no-install )?vitest run /);
  expect(readFileSync(join(world, "secret"), "utf8")).toBe(TOKEN);

  const checkout = join(world, "forks/ufo");
  writeFileSync(join(checkout, "replayed.txt"), "");
  git(checkout, "add", "replayed.txt");
  git(checkout, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-qm", "replayed");
  git(checkout, "push", "-q", ufo, "main");
  const replayed = git(ufo, "rev-parse", "main");

  expect(runScript()).toContain(replayed);
  expect(git(ufo, "rev-parse", "main")).toBe(replayed);
  const calls = readFileSync(join(world, "calls"), "utf8");
  expect(calls.match(/repo fork/g)).toHaveLength(3);
  expect(calls.match(/projects\/create/g)).toHaveLength(3);
  expect(calls).not.toContain(TOKEN);
});

it("sets up one fork with --only and leaves the others alone", () => {
  const output = runScript("--only", "pathe");

  expect(output).toContain("[Jane/pathe]");
  expect(output).not.toContain("Jane/ufo");
  expect(existsSync(join(world, "github.com/Jane/ufo.git"))).toBe(false);
  expect(existsSync(join(world, "github.com/Jane/humanize.git"))).toBe(false);
  expect(git(join(world, "github.com/Jane/pathe.git"), "rev-parse", "main^")).toBe(beforePatheFix);
  expect(readFileSync(join(world, "calls"), "utf8")).not.toMatch(/ufo|humanize/);
});

it("does nothing with options it does not know", () => {
  for (const args of [["--only"], ["--only", "other"], ["--only", "ufo", "--only", "pathe"], ["--force"]]) {
    const { status, stderr } = spawnSync(SCRIPT, args, { encoding: "utf8", timeout: 25_000, env: environment() });
    expect(status).toBe(2);
    expect(stderr).toContain("Usage:");
  }
  expect(existsSync(join(world, "calls"))).toBe(false);
});
