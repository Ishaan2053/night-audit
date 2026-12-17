import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEntry, type CommitStage, type EffectKey, type StepKey } from "../../src/ledger/entries.ts";
import { Journal } from "../../src/ledger/journal.ts";
import { openLedger, type Ledger, type Reconciled } from "../../src/ledger/ledger.ts";
import { LedgerLockedError } from "../../src/ledger/lock.ts";
import { readLedger } from "../../src/ledger/view.ts";
import { finishedCommits } from "../../src/report/night.ts";

const AT = "2026-12-18T01:02:03.000Z";
const PR: EffectKey = "aaa:gatekeeper:pr";

let dir: string;
let path: string;
let opened: Ledger[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-ledger-"));
  path = join(dir, ".nightaudit", "ledger.jsonl");
  opened = [];
});
afterEach(() => {
  for (const ledger of opened) ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

function open(): Ledger {
  const ledger = openLedger(path, { now: () => new Date(AT) });
  opened.push(ledger);
  return ledger;
}

function reopen(ledger: Ledger): Ledger {
  ledger.close();
  return open();
}

function runProcess(mode: string) {
  const script = join(import.meta.dirname, "ledger-process.ts");
  return spawnSync(process.execPath, [script, mode, path], { encoding: "utf8", timeout: 20_000 });
}

const neverReconcile = (): never => {
  throw new Error("reconcile must not be called");
};

describe("steps", () => {
  it("keeps each state across a restart", () => {
    const ledger = open();
    ledger.begin("aaa:analyst");
    ledger.begin("aaa:mutator");
    ledger.complete("aaa:mutator", { survivors: 1 });
    ledger.begin("aaa:fixer");
    ledger.park("aaa:fixer", "budget");

    const restarted = reopen(ledger);
    expect(restarted.status("aaa:intake")).toEqual({ state: "none" });
    expect(restarted.status("aaa:analyst")).toMatchObject({ state: "started", at: AT });
    expect(restarted.status("aaa:mutator")).toMatchObject({ state: "done", at: AT, result: { survivors: 1 } });
    expect(restarted.status("aaa:fixer")).toMatchObject({ state: "parked", at: AT, reason: "budget" });
    expect(restarted.entries()).toEqual(ledger.entries());
  });

  it("refuses to touch a finished step or complete one that was not started", () => {
    const ledger = open();
    expect(() => {
      ledger.complete("aaa:mutator", null);
    }).toThrow("Step aaa:mutator was not started");
    ledger.begin("aaa:mutator");
    ledger.complete("aaa:mutator", null);
    ledger.park("aaa:fixer", "refused");
    expect(() => {
      ledger.begin("aaa:mutator");
    }).toThrow("already done");
    expect(() => {
      ledger.park("aaa:mutator", "late");
    }).toThrow("already done");
    expect(() => {
      ledger.begin("aaa:fixer");
    }).toThrow("already parked");
  });

  it.each(["aaa:", ":fixer", "aaa:fixer:pr", "a a:fixer"])("rejects the key %j", (key) => {
    expect(() => {
      open().begin(key as StepKey);
    }).toThrow("expected sha:stage");
  });
});

describe("queue", () => {
  it("lists unfinished commits in order and ignores repeats", () => {
    const ledger = open();
    ledger.enqueue(["aaa", "bbb"]);
    ledger.enqueue(["bbb", "ccc"]);
    expect(ledger.queue()).toEqual(["aaa", "bbb", "ccc"]);
    expect(ledger.lastAuditedSha()).toBeUndefined();

    ledger.begin("aaa:mutator");
    ledger.complete("aaa:mutator", null);
    expect(ledger.queue()).toEqual(["aaa", "bbb", "ccc"]);
    ledger.begin("aaa:gatekeeper");
    ledger.complete("aaa:gatekeeper", null);
    ledger.park("bbb:mutator", "clean run failed");

    const restarted = reopen(ledger);
    restarted.enqueue(["aaa"]);
    expect(restarted.queue()).toEqual(["ccc"]);
    expect(restarted.lastAuditedSha()).toBe("bbb");
    expect(restarted.parked()).toEqual([{ sha: "bbb", stage: "mutator", reason: "clean run failed", at: AT }]);
  });

  it("does not move lastAuditedSha past an unfinished commit", () => {
    const ledger = open();
    ledger.enqueue(["aaa", "bbb"]);
    ledger.park("bbb:analyst", "no analysis");
    expect(ledger.lastAuditedSha()).toBeUndefined();
    expect(ledger.queue()).toEqual(["aaa"]);
  });

  it("rejects an invalid SHA", () => {
    expect(() => {
      open().enqueue(["a:b"]);
    }).toThrow('Invalid commit SHA "a:b"');
  });
});

describe("retrying a step", () => {
  it("keeps the state across a restart and lets the step begin again", () => {
    const ledger = open();
    ledger.enqueue(["aaa"]);
    ledger.begin("aaa:mutator");
    ledger.markRetrying("aaa:mutator", "disk full");

    const restarted = reopen(ledger);
    expect(restarted.entries()).toEqual(ledger.entries());
    expect(restarted.status("aaa:mutator")).toMatchObject({ state: "retrying", at: AT, reason: "disk full" });
    expect([restarted.queue(), restarted.parked()]).toEqual([["aaa"], []]);
    restarted.begin("aaa:mutator");
    restarted.complete("aaa:mutator", null);
    expect(restarted.status("aaa:mutator").state).toBe("done");
  });

  it("needs a started step", () => {
    const ledger = open();
    const mark = () => {
      ledger.markRetrying("aaa:mutator", "disk full");
    };
    expect(mark).toThrow("was not started");
    ledger.begin("aaa:mutator");
    mark();
    expect(mark).toThrow("was not started");
    expect(() => {
      ledger.complete("aaa:mutator", null);
    }).toThrow("was not started");
    ledger.park("aaa:mutator", "still full");
    expect(mark).toThrow("already parked");
  });
});

describe("retrying a commit", () => {
  it("keeps the cause and the result of a parked step across a restart", () => {
    const ledger = open();
    ledger.park("aaa:mutator", "disk full", { cause: "machine", result: { mutants: 3 } });
    ledger.park("bbb:mutator", "tests fail", { cause: "commit", result: null });
    ledger.park("ccc:mutator", "no details");
    const restarted = reopen(ledger);
    expect(restarted.entries()).toEqual(ledger.entries());
    expect(restarted.status("aaa:mutator")).toMatchObject({ cause: "machine", result: { mutants: 3 } });
    const common = { stage: "mutator", at: AT };
    expect(restarted.parked()).toStrictEqual([
      { ...common, sha: "aaa", reason: "disk full", cause: "machine", result: { mutants: 3 } },
      { ...common, sha: "bbb", reason: "tests fail", cause: "commit", result: null },
      { ...common, sha: "ccc", reason: "no details" },
    ]);
  });

  it("forgets the steps from the given stage onwards, keeps effects, and finishes once", async () => {
    const ledger = open();
    ledger.enqueue(["aaa", "bbb"]);
    ledger.begin("aaa:analyst");
    ledger.complete("aaa:analyst", { issues: 0 });
    ledger.begin("aaa:fixer");
    ledger.complete("aaa:fixer", null);
    await ledger.once(PR, () => 7, neverReconcile);
    ledger.park("aaa:gatekeeper", "no network");
    ledger.park("bbb:analyst", "no analysis");
    expect(ledger.lastAuditedSha()).toBe("bbb");
    ledger.retry("aaa", "fixer");

    const restarted = reopen(ledger);
    expect(restarted.entries()).toEqual(ledger.entries());
    expect(restarted.queue()).toEqual(["aaa"]);
    expect(restarted.lastAuditedSha()).toBeUndefined();
    expect(restarted.parked()).toMatchObject([{ sha: "bbb" }]);
    expect(restarted.status("aaa:analyst").state).toBe("done");
    expect(restarted.status("aaa:fixer").state).toBe("none");
    expect(restarted.status("aaa:gatekeeper").state).toBe("none");
    expect(await restarted.once(PR, () => 8, neverReconcile)).toBe(7);

    restarted.begin("aaa:gatekeeper");
    restarted.complete("aaa:gatekeeper", null);
    expect(restarted.queue()).toEqual([]);
    expect(restarted.parked()).toMatchObject([{ sha: "bbb" }]);
    expect([...finishedCommits(restarted.entries()).keys()]).toEqual(["bbb", "aaa"]);
  });

  it("has one finish and nothing parked after park, retry and finish", () => {
    const ledger = open();
    ledger.enqueue(["aaa"]);
    ledger.park("aaa:gatekeeper", "no network");
    ledger.retry("aaa", "gatekeeper");
    expect(finishedCommits(ledger.entries()).size).toBe(0);
    ledger.begin("aaa:gatekeeper");
    ledger.complete("aaa:gatekeeper", null);
    expect([...finishedCommits(ledger.entries())]).toMatchObject([["aaa", { index: 4 }]]);
    expect(ledger.parked()).toEqual([]);
  });

  it("refuses a commit that is not finished, an unknown stage, and a stage after the parked one", () => {
    const ledger = open();
    const retry = (sha: string, from: string) => () => {
      ledger.retry(sha, from as CommitStage);
    };
    ledger.enqueue(["aaa", "bbb"]);
    ledger.park("bbb:mutator", "disk full");
    const before = ledger.entries();
    expect(retry("aaa", "intake")).toThrow("Commit aaa is not finished");
    expect(retry("ccc", "intake")).toThrow("Commit ccc is not finished");
    expect(retry("b:b", "intake")).toThrow('Invalid commit SHA "b:b"');
    expect(retry("bbb", "reporter")).toThrow('Unknown stage "reporter"');
    expect(retry("bbb", "fixer")).toThrow("Commit bbb is parked at mutator, before fixer");
    expect(ledger.entries()).toEqual(before);
  });
});

describe("the format", () => {
  const line = (fields: object): string => JSON.stringify({ at: AT, ...fields });
  const step = { type: "step", key: "aaa:fixer" };

  it("still loads the lines of older versions", () => {
    const lines = [
      { type: "queued", sha: "aaa" },
      { ...step, state: "started" },
      { ...step, state: "done", result: null },
      { ...step, key: "aaa:gatekeeper", state: "parked", reason: "budget" },
      { type: "effect", key: PR, state: "started" },
      { type: "effect", key: PR, state: "done", result: 7 },
    ].map(line);
    mkdirSync(join(dir, ".nightaudit"));
    writeFileSync(path, `${lines.join("\n")}\n`);
    const ledger = open();
    expect(ledger.entries().map((entry) => JSON.stringify(entry))).toEqual(lines);
    expect(ledger.parked()).toStrictEqual([{ sha: "aaa", stage: "gatekeeper", reason: "budget", at: AT }]);
  });

  it.each([
    ["a retry from an unknown stage", { type: "retry", sha: "aaa", from: "reporter" }],
    ["a retry without a stage", { type: "retry", sha: "aaa" }],
    ["a retry of no commit", { type: "retry", sha: "a:b", from: "fixer" }],
    ["an unknown cause", { ...step, state: "parked", reason: "x", cause: "weather" }],
    ["a cause that is null", { ...step, state: "parked", reason: "x", cause: null }],
    ["a retrying step without a reason", { ...step, state: "retrying" }],
    ["a retrying effect", { type: "effect", key: PR, state: "retrying", reason: "x" }],
  ])("rejects %s", (_name, fields) => {
    expect(parseEntry(line(fields))).toBeUndefined();
  });
});

describe("once", () => {
  it("runs an effect once and returns the recorded result afterwards", async () => {
    const ledger = open();
    const create = vi.fn(() => Promise.resolve({ pr: 7 }));
    expect(await ledger.once(PR, create, neverReconcile)).toEqual({ pr: 7 });
    expect(await ledger.once(PR, create, neverReconcile)).toEqual({ pr: 7 });
    expect(await reopen(ledger).once(PR, create, neverReconcile)).toEqual({ pr: 7 });
    expect(create).toHaveBeenCalledTimes(1);
  });

  async function failOnce(): Promise<Ledger> {
    const ledger = open();
    const timeout = () => Promise.reject(new Error("timeout"));
    await expect(ledger.once(PR, timeout, neverReconcile)).rejects.toThrow("timeout");
    return ledger;
  }

  it("takes the reconciled result when the earlier attempt did happen", async () => {
    const ledger = reopen(await failOnce());
    const create = vi.fn(() => 8);
    expect(await ledger.once(PR, create, () => ({ happened: true, result: 7 }))).toBe(7);
    expect(await ledger.once(PR, create, neverReconcile)).toBe(7);
    expect(create).not.toHaveBeenCalled();
  });

  it("runs the effect when the earlier attempt did not happen", async () => {
    const ledger = await failOnce();
    expect(await ledger.once(PR, () => 8, () => ({ happened: false }))).toBe(8);
  });

  it("stays unresolved when reconcile fails", async () => {
    const ledger = await failOnce();
    const create = vi.fn(() => 8);
    const offline = () => Promise.reject(new Error("offline"));
    await expect(ledger.once(PR, create, offline)).rejects.toThrow("offline");
    expect(create).not.toHaveBeenCalled();
    const found: Reconciled<number> = { happened: true, result: 7 };
    expect(await ledger.once(PR, create, () => found)).toBe(7);
  });

  it("refuses a second call while the first is running", async () => {
    const ledger = open();
    const slow = () => new Promise<number>((resolve) => setImmediate(resolve, 7));
    const first = ledger.once(PR, slow, neverReconcile);
    await expect(ledger.once(PR, () => 8, neverReconcile)).rejects.toThrow("already running");
    expect(await first).toBe(7);
  });

  it("rejects a step key", async () => {
    await expect(open().once("aaa:gatekeeper" as EffectKey, () => 1, neverReconcile)).rejects.toThrow(
      "expected sha:stage:effect",
    );
  });
});

describe("crash recovery", () => {
  it("finds the interrupted step after a kill between begin and complete", () => {
    expect(runProcess("die-in-step").signal).toBe("SIGKILL");
    const ledger = open();
    expect(ledger.status("aaa:mutator").state).toBe("started");
    expect(ledger.queue()).toEqual(["aaa"]);
    ledger.begin("aaa:mutator");
    ledger.complete("aaa:mutator", null);
    expect(ledger.status("aaa:mutator").state).toBe("done");
  });

  it("reconciles an effect that was killed half way", async () => {
    expect(runProcess("die-in-effect").signal).toBe("SIGKILL");
    const create = vi.fn(() => 8);
    expect(await open().once(PR, create, () => ({ happened: true, result: 7 }))).toBe(7);
    expect(create).not.toHaveBeenCalled();
  });

  it("drops a last line cut at any byte, and keeps it when only the newline is lost", () => {
    const ledger = open();
    ledger.begin("aaa:mutator");
    const before = readFileSync(path).length;
    ledger.park("aaa:mutator", "café");
    ledger.close();
    const full = readFileSync(path);

    for (let size = before; size < full.length; size++) {
      writeFileSync(path, full.subarray(0, size));
      const expected = size === full.length - 1 ? "parked" : "started";
      expect(readLedger(path).status("aaa:mutator").state).toBe(expected);
      const repaired = open();
      expect(repaired.status("aaa:mutator").state).toBe(expected);
      repaired.begin("bbb:mutator");
      repaired.close();
      expect(readLedger(path).entries()).toEqual(repaired.entries());
    }
  });

  it("refuses a ledger damaged before its last line, and releases the lock", () => {
    open().close();
    for (const line of ["{", "null", "{}", `{"at":"${AT}","type":"step","key":"aaa:fixer","state":"done"}`]) {
      writeFileSync(path, "");
      appendFileSync(path, `{"at":"${AT}","type":"queued","sha":"aaa"}\n${line}\n`);
      expect(() => open()).toThrow("line 2 is not a ledger entry");
    }
    truncateSync(path);
    expect(open().queue()).toEqual([]);
  });

  it("stops writing after a failed write", () => {
    mkdirSync(join(dir, ".nightaudit"));
    const { journal } = Journal.open(path);
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const entry = { at: AT, type: "queued", sha: "aaa" } as const;
    expect(() => {
      journal.append({ ...entry, ...circular });
    }).toThrow("circular");
    expect(() => {
      journal.append(entry);
    }).toThrow("failed to write earlier");
    journal.close();
  });
});

describe("locking", () => {
  it("makes a second process exit with a clear message until the first one closes", () => {
    const ledger = open();
    const second = runProcess("open");
    expect(second.status).toBe(1);
    expect(second.stderr).toContain(`Another Night Audit process (pid ${String(process.pid)}) is using the ledger ${path}`);
    expect(readLedger(path).entries()).toEqual([]);

    ledger.close();
    expect(runProcess("open").status).toBe(0);
  });

  it("also locks within one process and leaves out an unknown pid", () => {
    open();
    rmSync(`${path}.pid`);
    expect(() => open()).toThrow(LedgerLockedError);
    expect(() => open()).toThrow(/^Another Night Audit process is using/);
  });

  it("reports a lock file that is not usable", () => {
    mkdirSync(`${path}.lock`, { recursive: true });
    expect(() => open()).toThrow("unable to open database file");
  });

  it("cannot be written to after close", () => {
    const ledger = open();
    ledger.close();
    ledger.close();
    expect(() => {
      ledger.begin("aaa:mutator");
    }).toThrow("is closed");
    expect(ledger.status("aaa:mutator")).toEqual({ state: "none" });
  });
});
