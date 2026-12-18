import { asArray, asRecord, asText, type JsonRecord } from "../adapters/json.ts";
import { systemClock } from "../clock.ts";
import type { Env } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import { openGit, type Git } from "../git/command.ts";
import { ghCli, type Gh } from "../git/github.ts";
import { parseGitHubRemote } from "../init/init.ts";
import { SonarApi } from "../sonar/api.ts";
import { SonarError } from "../sonar/errors.ts";
import type { Check, CheckResult } from "./checks.ts";

/** What the remote checks talk to, so that tests can fake it. */
export interface RemoteDeps {
  gh: Gh;
  git: Git;
  /** Left out when `SONAR_TOKEN` is missing or unusable: the local checks report that. */
  sonar?: Pick<SonarApi, "getOnce"> | undefined;
}

/** Builds the remote dependencies; undefined leaves the remote checks out. */
export type RemoteFactory = (cwd: string, env: Env) => RemoteDeps | undefined;

const WORKFLOW_FILE = "nightaudit.yml";
const COMMAND_TIMEOUT_MS = 20_000;
const SONAR_TIMEOUT_MS = 20_000;
const FAILED_CONCLUSIONS = ["failure", "timed_out", "startup_failure"];

/** The real `gh`, git and SonarQube Cloud. Each command and request ends well within a check's 30 s. */
export const systemRemote: RemoteFactory = (cwd, env) => ({
  gh: ghCli(COMMAND_TIMEOUT_MS),
  git: openGit(cwd, COMMAND_TIMEOUT_MS),
  sonar: sonarOrUndefined(env),
});

function sonarOrUndefined(env: Env): SonarApi | undefined {
  try {
    const options = { clock: systemClock, baseUrl: "https://sonarcloud.io/api", requestTimeoutMs: SONAR_TIMEOUT_MS };
    return new SonarApi({ token: env["SONAR_TOKEN"], ...options });
  } catch {
    return undefined;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The value of a header in the output of `gh api --include`, which starts with the status line and headers. */
export function headerValue(output: string, name: string): string | undefined {
  const head = output.split(/\r?\n\r?\n/, 1)[0] ?? "";
  const prefix = `${name.toLowerCase()}:`;
  const line = head.split(/\r?\n/).find((candidate) => candidate.toLowerCase().startsWith(prefix));
  return line?.slice(prefix.length).trim();
}

/** Signed in, and a classic token has the `repo` scope. Never shows the reply, which names the user. */
function signInCheck(gh: Gh): Check {
  const fix = "sign in with 'gh auth login', or export GITHUB_TOKEN with a token that has the 'repo' scope";
  return {
    name: "GitHub sign-in",
    run: async () => {
      let reply: string;
      try {
        reply = await gh(["api", "--include", "user"]);
      } catch {
        return { status: "fail", detail: "'gh api user' failed: gh is not signed in, or GitHub cannot be reached", fix };
      }
      const scopes = headerValue(reply, "X-Oauth-Scopes");
      if (scopes === undefined) return { status: "ok", detail: "signed in (fine-grained token: scopes not checked)" };
      if (scopes.split(",").map((scope) => scope.trim()).includes("repo")) return { status: "ok", detail: "signed in, 'repo' scope" };
      return { status: "fail", detail: "the token has no 'repo' scope", fix };
    },
  };
}

function pushCheck(gh: Gh, repo: string): Check {
  return {
    name: "GitHub push",
    run: async () => {
      const reply = asRecord(parseJson(await gh(["api", `repos/${repo}`])));
      if (asRecord(reply["permissions"])["push"] === true) return { status: "ok", detail: `may push to ${repo}` };
      const fix = `use a GitHub account or token with write access to ${repo}: Night Audit pushes branches and merges`;
      return { status: "fail", detail: `no push permission on ${repo}`, fix };
    },
  };
}

/** Never prints the URL of `origin`: it can contain a password. */
function originCheck(git: Git, repo: string): Check {
  return {
    name: "origin",
    run: async () => {
      const fix = `point origin at the configured repo: git remote set-url origin https://github.com/${repo}.git`;
      let url: string;
      try {
        url = (await git.run(["remote", "get-url", "origin"])).trim();
      } catch {
        return { status: "fail", detail: "this repository has no remote 'origin'", fix };
      }
      const remote = parseGitHubRemote(url);
      if (remote === undefined) return { status: "fail", detail: "origin is not a GitHub repository", fix };
      if (`${remote.owner}/${remote.name}`.toLowerCase() === repo.toLowerCase()) return { status: "ok", detail: `origin is ${repo}` };
      return { status: "fail", detail: `origin is not ${repo}`, fix };
    },
  };
}

interface Workflow {
  id: string;
  name: string;
  path: string;
  state: string;
}

interface LastRun {
  status: string;
  conclusion: string;
}

function isNightAudit({ path }: Workflow): boolean {
  return path.split("/").at(-1) === WORKFLOW_FILE;
}

async function listWorkflows(gh: Gh, repo: string): Promise<Workflow[]> {
  const reply = await gh(["workflow", "list", "--all", "--json", "id,name,path,state", "-R", repo]);
  return asArray(parseJson(reply)).map((item) => {
    const record = asRecord(item);
    const id = record["id"];
    return {
      id: typeof id === "number" ? String(id) : asText(id),
      name: asText(record["name"]),
      path: asText(record["path"]),
      state: asText(record["state"]),
    };
  });
}

/** The last run of a workflow on the main branch, if it ever ran there. */
async function lastRun(gh: Gh, config: NightAuditConfig, workflow: string): Promise<LastRun | undefined> {
  const { repo, mainBranch } = config;
  const args = ["run", "list", "--workflow", workflow, "--branch", mainBranch, "--limit", "1"];
  const reply = await gh([...args, "--json", "headSha,status,conclusion", "-R", repo]);
  const first = asArray(parseJson(reply))[0];
  if (first === undefined) return undefined;
  const record = asRecord(first);
  return { status: asText(record["status"]), conclusion: asText(record["conclusion"]) };
}

function nightAuditRunResult(run: LastRun | undefined, config: NightAuditConfig): CheckResult {
  const where = `${WORKFLOW_FILE} on ${config.mainBranch}`;
  const look = `see 'gh run list --workflow ${WORKFLOW_FILE} -R ${config.repo}'`;
  if (run === undefined) return { status: "warn", detail: `${where} has not run yet`, fix: `push to ${config.mainBranch}, or start it with 'gh workflow run ${WORKFLOW_FILE} -R ${config.repo}'` };
  if (run.status !== "completed") return { status: "warn", detail: `${where} is running`, fix: "wait for it to finish, then run doctor again" };
  if (run.conclusion === "success") return { status: "ok", detail: `the last run of ${where} succeeded` };
  return { status: "warn", detail: `the last run of ${where} ended '${run.conclusion}'`, fix: `${look} and make it pass: SonarQube needs an analysis of ${config.mainBranch}` };
}

function nightAuditWorkflowCheck(gh: Gh, config: NightAuditConfig, workflows: () => Promise<Workflow[]>): Check {
  return {
    name: "Night Audit workflow",
    run: async () => {
      if (!(await workflows()).some(isNightAudit)) return { status: "ok", detail: `no ${WORKFLOW_FILE}: another workflow scans` };
      return nightAuditRunResult(await lastRun(gh, config, WORKFLOW_FILE), config);
    },
  };
}

function hasFailed(run: LastRun | undefined): boolean {
  return run?.status === "completed" && FAILED_CONCLUSIONS.includes(run.conclusion);
}

function otherWorkflowsCheck(gh: Gh, config: NightAuditConfig, workflows: () => Promise<Workflow[]>): Check {
  return {
    name: "other workflows",
    run: async () => {
      const active = (await workflows()).filter((workflow) => workflow.state === "active" && !isNightAudit(workflow));
      const runs = await Promise.all(active.map((workflow) => lastRun(gh, config, workflow.id)));
      const failing = active.filter((_, index) => hasFailed(runs[index]));
      if (failing.length === 0) return { status: "ok", detail: `no other active workflow fails on ${config.mainBranch}` };
      const names = failing.map(({ name, path }) => `${name} (${path})`).join(", ");
      const disable = failing.map(({ id }) => `'gh workflow disable ${id} -R ${config.repo}'`).join(", ");
      const fix = `fix or disable them (${disable}), or list the checks that count under requiredChecks in nightaudit.yml: a failing check blocks the merge of every fix`;
      return { status: "warn", detail: `failing on ${config.mainBranch}: ${names}`, fix };
    },
  };
}

/** Asks once and shares the answer between the two workflow checks. */
function once<T>(work: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | undefined;
  return () => (promise ??= work());
}

export function gitHubChecks(config: NightAuditConfig, { gh, git }: RemoteDeps): Check[] {
  const workflows = once(() => listWorkflows(gh, config.repo));
  return [
    signInCheck(gh),
    pushCheck(gh, config.repo),
    originCheck(git, config.repo),
    nightAuditWorkflowCheck(gh, config, workflows),
    otherWorkflowsCheck(gh, config, workflows),
  ];
}

function isKind(error: unknown, kind: SonarError["kind"]): boolean {
  return error instanceof SonarError && error.kind === kind;
}

/** Only `isLoggedIn: true` proves the token. Never shows the user. */
function sonarTokenCheck(sonar: Pick<SonarApi, "getOnce">): Check {
  const fix = "create a token in SonarQube (My Account > Security) and export it as SONAR_TOKEN";
  return {
    name: "SonarQube token",
    run: async () => {
      let reply: JsonRecord;
      try {
        reply = await sonar.getOnce("users/current", {});
      } catch (error) {
        if (isKind(error, "unauthorized")) return { status: "fail", detail: "SonarQube rejected SONAR_TOKEN (HTTP 401)", fix };
        throw error;
      }
      if (reply["isLoggedIn"] === true) return { status: "ok", detail: "SonarQube accepts SONAR_TOKEN" };
      return { status: "fail", detail: "SonarQube does not log in with SONAR_TOKEN", fix };
    },
  };
}

function projectResult(reply: JsonRecord, key: string): CheckResult {
  const autoscan = reply["autoscanEnabled"];
  if (autoscan === false) return { status: "ok", detail: `${key} exists, automatic analysis is off` };
  if (autoscan === true) {
    const fix = "turn off Automatic Analysis (Administration > Analysis Method): it conflicts with the scan in CI";
    return { status: "fail", detail: `${key} has automatic analysis on`, fix };
  }
  return { status: "warn", detail: `navigation/component gave no autoscanEnabled for ${key}` };
}

/** `navigation/component` is internal: anything but a missing project or a clear answer is a warning. Its `badgeToken` is never shown. */
function sonarProjectCheck(sonar: Pick<SonarApi, "getOnce">, key: string): Check {
  return {
    name: "SonarQube project",
    run: async () => {
      try {
        return projectResult(await sonar.getOnce("navigation/component", { component: key }), key);
      } catch (error) {
        if (isKind(error, "not-found")) {
          return { status: "fail", detail: `project ${key} not found`, fix: "create it in SonarQube, or correct sonar.projectKey" };
        }
        const detail = error instanceof SonarError ? error.message : "unexpected answer from navigation/component";
        return { status: "warn", detail };
      }
    },
  };
}

async function remoteHead(git: Git, branch: string): Promise<string | undefined> {
  const reply = await git.run(["ls-remote", "--end-of-options", "origin", `refs/heads/${branch}`]);
  return /^([0-9a-f]{40,64})\s/m.exec(reply)?.[1];
}

function analysisCheck(sonar: Pick<SonarApi, "getOnce">, git: Git, config: NightAuditConfig): Check {
  const { mainBranch } = config;
  const project = config.sonar.projectKey;
  return {
    name: "SonarQube analysis",
    run: async () => {
      const head = await remoteHead(git, mainBranch);
      if (head === undefined) return { status: "warn", detail: `origin has no branch ${mainBranch}`, fix: "correct mainBranch in nightaudit.yml" };
      const reply = await sonar.getOnce("project_analyses/search", { project, branch: mainBranch, ps: "100" });
      const revisions = asArray(reply["analyses"]).map((analysis) => asText(asRecord(analysis)["revision"]));
      const short = head.slice(0, 7);
      if (revisions.includes(head)) return { status: "ok", detail: `the head of ${mainBranch} (${short}) is analysed` };
      const fix = `let the scan in CI finish on ${mainBranch}, and check its log if it failed`;
      return { status: "warn", detail: `no analysis of the head of ${mainBranch} (${short})`, fix };
    },
  };
}

function gateCheck(sonar: Pick<SonarApi, "getOnce">, config: NightAuditConfig): Check {
  const params = { projectKey: config.sonar.projectKey, branch: config.mainBranch };
  return {
    name: "quality gate",
    run: async () => {
      const reply = await sonar.getOnce("qualitygates/project_status", params);
      const status = asText(asRecord(reply["projectStatus"])["status"]);
      if (status === "OK") return { status: "ok", detail: `passed on ${config.mainBranch}` };
      if (status === "ERROR") return { status: "warn", detail: `failed on ${config.mainBranch}`, fix: "fix the failed conditions in SonarQube so new problems stand out" };
      return { status: "warn", detail: `none on ${config.mainBranch}`, fix: "assign a quality gate to the project in SonarQube" };
    },
  };
}

export function sonarChecks(config: NightAuditConfig, { sonar, git }: RemoteDeps): Check[] {
  if (sonar === undefined) return [];
  return [
    sonarTokenCheck(sonar),
    sonarProjectCheck(sonar, config.sonar.projectKey),
    analysisCheck(sonar, git, config),
    gateCheck(sonar, config),
  ];
}

/** Read-only checks of GitHub and SonarQube. */
export function remoteChecks(config: NightAuditConfig, deps: RemoteDeps): Check[] {
  return [...gitHubChecks(config, deps), ...sonarChecks(config, deps)];
}
