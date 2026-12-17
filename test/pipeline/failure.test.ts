import { describe, expect, it } from "vitest";
import { CommandError } from "../../src/git/command.ts";
import { findGit } from "../../src/git/executable.ts";
import { RemoteError } from "../../src/git/remote.ts";
import { classifyFailure, classifyTirion, isProviderBusy, StepFailure, type Failure } from "../../src/pipeline/failure.ts";
import { SonarError, type SonarErrorKind } from "../../src/sonar/errors.ts";
import type { TirionParkReason, TirionRun } from "../../src/tirion/run.ts";
import { DONE } from "./world.ts";

const RETRY: Failure = { cause: "machine", retry: true };
const NO_RETRY: Failure = { cause: "machine", retry: false };
const COMMIT: Failure = { cause: "commit", retry: false };

function failed(label: string, stderr: string, stdout = ""): CommandError {
  return new CommandError(label, "failed (1)", stderr, stdout);
}

function timedOut(label: string, stdout = ""): CommandError {
  return new CommandError(label, "timed out after 1000 ms", "", stdout, true);
}

function sonar(kind: SonarErrorKind, cause?: unknown): SonarError {
  return new SonarError(kind, `SonarQube: ${kind}`, { cause });
}

/** As `runRemote` throws it. */
function remote(stderr: string): RemoteError {
  const cause = failed("git push", stderr);
  return new RemoteError(cause.message, { cause });
}

function nodeError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function missingGit(): unknown {
  try {
    return findGit(["/missing"]);
  } catch (error) {
    return error;
  }
}

function circular(): Error {
  const error = new Error("outer");
  error.cause = new Error("inner", { cause: error });
  return error;
}

const REJECTED = "! [rejected] abc -> main (fetch first)";
const REMOTE_REJECTED = "! [remote rejected] abc -> main (protected branch hook declined)";

const ROWS: [name: string, error: unknown, expected: Failure][] = [
  ["SonarQube unavailable", sonar("unavailable"), RETRY],
  ["SonarQube rate limit", sonar("rate-limited"), RETRY],
  ["SonarQube timeout", sonar("timeout"), NO_RETRY],
  ["SonarQube timeout caused by unavailable", sonar("timeout", sonar("unavailable")), NO_RETRY],
  ["SonarQube unauthorized", sonar("unauthorized"), NO_RETRY],
  ["SonarQube forbidden", sonar("forbidden"), NO_RETRY],
  ["another SonarQube error", sonar("rejected"), COMMIT],

  ["a failed fetch", remote("fatal: unable to access 'https://github.com/a/b/'"), RETRY],
  ["a rejected push", remote(REJECTED), COMMIT],
  ["a push that the remote rejected", remote(REMOTE_REJECTED), COMMIT],
  ["a rejected push without RemoteError", failed("git push", REJECTED), COMMIT],
  ["a push without a valid login", remote("fatal: Authentication failed for 'https://github.com/a/b/'"), NO_RETRY],
  ["a push without a login", remote("fatal: could not read Username for 'https://github.com'"), NO_RETRY],
  ["a push without permission", remote("The requested URL returned error: 403"), NO_RETRY],
  ["a push without an SSH key", remote("git@github.com: Permission denied (publickey)."), NO_RETRY],

  ["a git timeout", timedOut("git log"), RETRY],
  ["a gh timeout", timedOut("gh pr view"), RETRY],
  ["a gh server error", failed("gh pr view", "HTTP 502: Bad Gateway"), RETRY],
  ["a gh rate limit", failed("gh pr view", "HTTP 403: API rate limit exceeded"), RETRY],
  ["gh without a login", failed("gh pr view", "To get started with GitHub CLI, please run:  gh auth login"), NO_RETRY],
  ["gh with a wrong token", failed("gh pr view", "HTTP 401: Bad credentials"), NO_RETRY],
  ["another git error", failed("git show", "fatal: bad object abc"), COMMIT],
  ["another gh error", failed("gh pr merge", "Pull request is not mergeable"), COMMIT],

  ["EXDEV", nodeError("EXDEV", "EXDEV: cross-device link not permitted, rename 'a' -> 'b'"), RETRY],
  ["a cross-device link in a command", failed("mutmut", "OSError: [Errno 18] Invalid cross-device link"), RETRY],
  ["ENOSPC", nodeError("ENOSPC", "write failed"), RETRY],
  ["a full disk in a command", failed("git commit", "fatal: write error: No space left on device"), RETRY],
  ["ENOMEM", nodeError("ENOMEM", "spawn ENOMEM"), RETRY],
  ["EMFILE", nodeError("EMFILE", "EMFILE: too many open files, open 'a'"), RETRY],
  ["a killed program", new CommandError("vitest", "failed (SIGKILL)", ""), RETRY],
  ["another Node error", nodeError("ENOENT", "ENOENT: no such file or directory, open 'a'"), COMMIT],
  ["a missing program", missingGit(), NO_RETRY],

  ["npm", failed("npm ci", "npm error code ECONNRESET"), RETRY],
  ["pnpm", failed("pnpm install", "", "ERR_PNPM_META_FETCH_FAIL"), RETRY],
  ["yarn", failed("yarn install", ""), RETRY],
  ["pip", failed("pip install -e .", ""), RETRY],
  ["venv", failed("python -m venv", ""), RETRY],
  ["an installation timeout", timedOut("npm install", "npm warn ERESOLVE overriding peer dependency"), RETRY],
  ["an outdated pnpm lockfile", failed("pnpm install", "", "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install"), COMMIT],
  ["an outdated lockfile with a package named network", failed("pnpm install", "", "ERR_PNPM_OUTDATED_LOCKFILE network@1"), COMMIT],
  ["an outdated npm lockfile", failed("npm ci", "npm error code EUSAGE"), COMMIT],
  ["a dependency conflict", failed("npm ci", "npm error code ERESOLVE"), COMMIT],
  ["a missing version in npm", failed("npm install", "npm error code ETARGET"), COMMIT],
  ["a missing version in pnpm", failed("pnpm install", "", "No matching version found for a@9"), COMMIT],
  ["the wrong Python", failed("pip install -e .", "ERROR: Package 'a' requires a different Python: 3.9"), COMMIT],

  ["a vitest timeout", timedOut("vitest"), COMMIT],
  ["a pytest timeout", timedOut("pytest"), COMMIT],
  ["a StrykerJS timeout", timedOut("StrykerJS"), COMMIT],
  ["a mutmut timeout", timedOut("mutmut"), COMMIT],
  ["a connection text of a test runner", failed("vitest", "connection refused"), COMMIT],
  ["an unknown error", new Error("connection of another kind"), COMMIT],
  ["a value that is not an error", "ENOSPC", COMMIT],

  ["the cause of an unknown error", new Error("outer", { cause: sonar("unavailable") }), RETRY],
  ["causes in a circle", circular(), COMMIT],
  ["a StepFailure", new StepFailure("CI did not finish", NO_RETRY, { cause: sonar("unavailable") }), NO_RETRY],
  ["several errors, one of the machine", new AggregateError([new Error("a"), sonar("unavailable")]), RETRY],
  ["several errors, one needs repair", new AggregateError([sonar("forbidden"), sonar("unavailable")]), NO_RETRY],
  ["several errors, none of the machine", new AggregateError([new Error("a"), timedOut("vitest")]), COMMIT],
];

describe("classifyFailure", () => {
  it.each(ROWS)("%s", (_name, error, expected) => {
    expect(classifyFailure(error)).toEqual(expected);
  });
});

describe("StepFailure", () => {
  it("carries the failure and the result", () => {
    const error = new StepFailure("stopped", NO_RETRY, { result: { pulls: [7] } });
    expect(error).toMatchObject({ message: "stopped", failure: NO_RETRY, result: { pulls: [7] } });
    expect(new StepFailure("stopped", COMMIT).result).toBeUndefined();
  });
});

function parked(reason: TirionParkReason, detail = ""): TirionRun {
  return { ...DONE, status: "parked", reason, detail };
}

describe("isProviderBusy", () => {
  it.each([
    "provider returned HTTP 429",
    "rate_limit_error",
    "Too many requests",
    "Overloaded",
    "the model is at capacity",
    "The provider didn’t take the request",
    "quota exhausted; resets in 2h",
    "Your Claude plan's limit is reached",
    "Your Claude plan’s limit is reached",
    "is out of quota",
    "weekly limit reached",
    "You've hit your session limit",
    "Opus limit reached",
    "spending limit reached",
  ])("is true for: %s", (detail) => {
    expect(isProviderBusy(parked("failed", detail))).toBe(true);
  });

  it.each(["Disk quota exceeded", "context limit reached", "turn limit reached", "error 4290"])("is false for: %s", (detail) => {
    expect(isProviderBusy(parked("failed", detail))).toBe(false);
  });

  it("looks only at the error text of a failed run", () => {
    expect(isProviderBusy(parked("timeout", "usage limit"))).toBe(false);
    expect(isProviderBusy({ ...DONE, finalText: "usage limit" })).toBe(false);
  });
});

describe("classifyTirion", () => {
  it.each<[name: string, run: TirionRun, expected: Failure | undefined]>([
    ["a lost connection", parked("connection-lost"), NO_RETRY],
    ["an interruption", parked("interrupted"), NO_RETRY],
    ["a busy provider", parked("failed", "429 Too Many Requests"), NO_RETRY],
    ["another failure", parked("failed", "step failed"), undefined],
    ["a refused permission", parked("permission_fail", "rate limit"), undefined],
    ["a timeout", parked("timeout"), undefined],
    ["a finished run", DONE, undefined],
  ])("%s", (_name, run, expected) => {
    expect(classifyTirion(run)).toEqual(expected);
  });
});
