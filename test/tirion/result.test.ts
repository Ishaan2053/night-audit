import { describe, expect, it } from "vitest";
import { describeTirionExit, parseTirionResult } from "../../src/tirion/result.ts";

describe("describeTirionExit", () => {
  it.each([
    [0, "ok"],
    [1, "failed"],
    [2, "usage-error"],
    [3, "not-found"],
    [75, "connection-lost"],
    [130, "interrupted"],
    [143, "timeout"],
    [99, "unknown"],
  ])("maps %i to %s", (code, expected) => {
    expect(describeTirionExit(code)).toBe(expected);
  });
});

describe("parseTirionResult", () => {
  const valid = { final_text: "READY", outcome: { status: "completed" }, session_id: "sess_1", exit_code: 0 };

  it("reads the result fields", () => {
    expect(parseTirionResult(`${JSON.stringify(valid)}\n`)).toEqual({
      finalText: "READY",
      outcome: "completed",
      reason: "",
      classification: "",
      error: "",
      sessionId: "sess_1",
    });
  });

  it("reads why a run stopped", () => {
    const stopped = {
      outcome: { status: "incomplete", reason: "step_limit" },
      exit_classification: "incomplete",
      error: "stopped",
    };
    expect(parseTirionResult(JSON.stringify(stopped))).toEqual({
      finalText: "",
      outcome: "incomplete",
      reason: "step_limit",
      classification: "incomplete",
      error: "stopped",
      sessionId: "",
    });
  });

  it("accepts a plain string outcome", () => {
    expect(parseTirionResult(JSON.stringify({ ...valid, outcome: "failed" })).outcome).toBe("failed");
  });

  it.each([null, undefined])("treats a final text of %s as empty", (finalText) => {
    expect(parseTirionResult(JSON.stringify({ ...valid, final_text: finalText })).finalText).toBe("");
  });

  it.each([
    ["empty output", "", "not JSON"],
    ["truncated JSON", '{"final_text":', "not JSON"],
    ["null", "null", "not a JSON object"],
    ["an array", "[]", "not a JSON object"],
    ["a non-string session", JSON.stringify({ ...valid, session_id: 7 }), "session_id"],
    ["a missing outcome", JSON.stringify({ ...valid, outcome: undefined }), "outcome"],
    ["an outcome without status", JSON.stringify({ ...valid, outcome: {} }), "outcome"],
    ["a non-string final text", JSON.stringify({ ...valid, final_text: 1 }), "final_text"],
  ])("rejects %s", (_name, stdout, message) => {
    expect(() => parseTirionResult(stdout)).toThrow(message);
  });
});
