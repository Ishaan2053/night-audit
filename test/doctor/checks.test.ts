import { describe, expect, it } from "vitest";
import { findingsExitCode, renderFindings, runChecks, type Check, type Finding } from "../../src/doctor/checks.ts";

const OK: Check = { name: "fine", run: () => ({ status: "ok", detail: "all good" }) };

describe("runChecks", () => {
  it("turns a broken and a hanging check into fails, and still runs the others", async () => {
    const broken: Check = {
      name: "broken",
      run: () => {
        throw new Error("boom");
      },
    };
    const hanging: Check = { name: "hanging", timeoutMs: 20, run: () => new Promise(() => undefined) };
    const findings = await runChecks([broken, hanging, OK]);
    expect(findings).toEqual([
      { name: "broken", status: "fail", detail: "boom" },
      { name: "hanging", status: "fail", detail: "no answer within 0 s" },
      { name: "fine", status: "ok", detail: "all good" },
    ]);
    expect(renderFindings(findings)).toHaveLength(3);
  });

  it("turns a rejected promise into a fail", async () => {
    const rejected: Check = { name: "rejected", run: () => Promise.reject(new Error("no")) };
    expect(await runChecks([rejected])).toEqual([{ name: "rejected", status: "fail", detail: "no" }]);
  });
});

describe("renderFindings", () => {
  const findings: Finding[] = [
    { name: "a", status: "ok", detail: "fine" },
    { name: "b", status: "warn", detail: "hmm", fix: "do this" },
    { name: "c", status: "fail", detail: "bad", fix: "do that" },
    { name: "d", status: "fail", detail: "worse" },
  ];

  it("prints fail first, then warn, then ok, with a fix line where there is one", () => {
    expect(renderFindings(findings)).toEqual([
      "FAIL  c: bad",
      "      fix: do that",
      "FAIL  d: worse",
      "WARN  b: hmm",
      "      fix: do this",
      "OK    a: fine",
    ]);
  });

  it("exits 1 on any fail, and 0 with only warnings", () => {
    expect(findingsExitCode(findings)).toBe(1);
    expect(findingsExitCode(findings.filter(({ status }) => status !== "fail"))).toBe(0);
    expect(findingsExitCode([])).toBe(0);
  });
});
