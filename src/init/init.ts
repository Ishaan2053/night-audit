import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_FILE, type Env } from "../config/load.ts";
import { isSonarKey } from "../config/schema.ts";
import { findGit } from "../git/executable.ts";
import { detectProject, type DetectedProject } from "./detect.ts";
import { configTemplate, sonarTemplate, workflowTemplate, type RepoIdentity } from "./templates.ts";

export const SONAR_FILE = "sonar-project.properties";
export const WORKFLOW_FILE = ".github/workflows/nightaudit.yml";

/** Runs git with the given arguments; undefined when it fails. */
export type GitReader = (args: readonly string[]) => string | undefined;

export interface InitResult {
  project: DetectedProject;
  written: string[];
  skipped: { path: string; reason: string }[];
  /** Things the user has to fill in or know about. */
  notes: string[];
}

export function gitReader(cwd: string): GitReader {
  const gitPath = findGit();
  return (args) => {
    try {
      const stdout = execFileSync(gitPath, args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
      });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  };
}

/** Owner and name from a GitHub remote URL (HTTPS or SSH). Any credentials in the URL are dropped. */
export function parseGitHubRemote(url: string): { owner: string; name: string } | undefined {
  const path = /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/]+@)?github\.com(?::\d+\/|[:/])(.+)$/i.exec(url)?.[1];
  const match = /^([\w-]+)\/([\w.-]+)$/.exec(path?.replace(/\/$/, "").replace(/\.git$/, "") ?? "");
  return match?.[1] !== undefined && match[2] !== undefined ? { owner: match[1], name: match[2] } : undefined;
}

/** A usable value of `key` in an existing sonar-project.properties. */
function sonarProperty(dir: string, key: string): string | undefined {
  const path = join(dir, SONAR_FILE);
  if (!existsSync(path)) return undefined;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const separator = line.indexOf("=");
    const value = line.slice(separator + 1).trim();
    if (separator > 0 && line.slice(0, separator).trim() === key && isSonarKey(value)) return value;
  }
  return undefined;
}

function identify(dir: string, env: Env, git: GitReader): RepoIdentity {
  const remote = parseGitHubRemote(git(["remote", "get-url", "origin"]) ?? "");
  const head = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  // The <placeholders> do not pass config validation, so a forgotten one cannot go unnoticed.
  return {
    repo: remote ? `${remote.owner}/${remote.name}` : "<owner>/<name>",
    mainBranch: head?.replace(/^origin\//, "") ?? "main",
    organization:
      sonarProperty(dir, "sonar.organization") ??
      (env["SONAR_ORGANIZATION"]?.trim() || remote?.owner.toLowerCase() || "<organization>"),
    projectKey:
      sonarProperty(dir, "sonar.projectKey") ?? (remote ? `${remote.owner}_${remote.name}` : "<project-key>"),
  };
}

/** The existing workflow that already runs a SonarQube scan, if any. */
function findScanWorkflow(dir: string): string | undefined {
  const workflows = join(dir, dirname(WORKFLOW_FILE));
  if (!existsSync(workflows)) return undefined;
  return readdirSync(workflows)
    .filter((name) => /\.ya?ml$/.test(name))
    .find((name) =>
      /sonarqube-scan-action|sonarcloud-github-action|sonar-scanner/.test(readFileSync(join(workflows, name), "utf8")),
    );
}

/** Creates the file, or returns false when something is already there. */
function createFile(dir: string, path: string, contents: string): boolean {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, contents, { flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

function notesFor(identity: RepoIdentity, project: DetectedProject, written: readonly string[]): string[] {
  const notes: string[] = [];
  if (Object.values(identity).some((value: string) => value.startsWith("<"))) {
    notes.push("No GitHub remote named origin found: replace the <placeholders> in the generated files.");
  } else if (written.includes(CONFIG_FILE) || written.includes(SONAR_FILE)) {
    notes.push(`Check the SonarQube organization (${identity.organization}) and project key (${identity.projectKey}).`);
  }
  if (written.includes(WORKFLOW_FILE)) {
    notes.push("The scan runs once SONAR_TOKEN is set as a GitHub Actions secret.");
    if (project.testRunner === "vitest" && !project.hasCoverageProvider) {
      notes.push("@vitest/coverage-v8 is not a dependency; the workflow installs it on each run.");
    }
    if (project.testRunner === "mocha") {
      notes.push(
        "The workflow runs Mocha without coverage. For coverage in SonarQube, set it up by hand, such as with c8, to write coverage/lcov.info.",
      );
    }
  }
  return notes;
}

/** Writes the Night Audit files for the repository at `dir`. Never changes an existing file. */
export function initRepo(dir: string, env: Env, git: GitReader = gitReader(dir)): InitResult {
  const root = git(["rev-parse", "--show-toplevel"]);
  if (root !== undefined && realpathSync(root) !== realpathSync(dir)) {
    throw new Error(`Run this from the repository root: ${root}`);
  }
  const project = detectProject(dir);
  const identity = identify(dir, env, git);
  const scanWorkflow = findScanWorkflow(dir);
  const result: InitResult = { project, written: [], skipped: [], notes: [] };

  const create = (path: string, contents: string): void => {
    if (createFile(dir, path, contents)) result.written.push(path);
    else result.skipped.push({ path, reason: "already exists" });
  };
  create(CONFIG_FILE, configTemplate(identity, project));
  create(SONAR_FILE, sonarTemplate(identity, project));
  if (scanWorkflow === undefined || existsSync(join(dir, WORKFLOW_FILE))) {
    create(WORKFLOW_FILE, workflowTemplate(identity, project));
  } else {
    result.skipped.push({ path: WORKFLOW_FILE, reason: `${scanWorkflow} already runs a SonarQube scan` });
  }
  result.notes = notesFor(identity, project, result.written);
  return result;
}
