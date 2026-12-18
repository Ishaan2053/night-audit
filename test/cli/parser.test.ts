import { describe, expect, it } from "vitest";
import { COMMANDS, helpText, parseCli } from "../../src/cli/parser.ts";

describe("parseCli", () => {
  it.each(["init", "run", "status", "doctor", "report", "retry", "replay", "drill", "demo"])("accepts the %s command", (name) => {
    expect(parseCli([name])).toEqual({ kind: "command", name, options: {} });
  });

  it.each([[[]], [["--help"]], [["-h"]], [["run", "--help"]]])("shows help for %j", (argv) => {
    expect(parseCli(argv)).toEqual({ kind: "help" });
  });

  it.each(["--version", "-v"])("recognises %s", (flag) => {
    expect(parseCli([flag])).toEqual({ kind: "version" });
  });

  it("reads command options in both forms", () => {
    expect(parseCli(["replay", "--count", "3", "--interval=20m"])).toEqual({
      kind: "command",
      name: "replay",
      options: { count: "3", interval: "20m" },
    });
  });

  it("reads the action of schedule", () => {
    expect(parseCli(["schedule", "install", "--at", "23:00", "--hours", "7"])).toEqual({
      kind: "command",
      name: "schedule",
      action: "install",
      options: { at: "23:00", hours: "7" },
    });
  });

  it("reads the argument of retry", () => {
    expect(parseCli(["retry", "abc1234"])).toEqual({ kind: "command", name: "retry", argument: "abc1234", options: {} });
    expect(parseCli(["retry", "--machine"])).toEqual({ kind: "command", name: "retry", options: { machine: true } });
  });

  it("reads the first commit of run", () => {
    expect(parseCli(["run", "--since", "abc1234"])).toEqual({ kind: "command", name: "run", options: { since: "abc1234" } });
    expect(parseCli(["run", "--since="])).toEqual({ kind: "command", name: "run", options: { since: "" } });
  });

  it("reads a flag, which takes no value", () => {
    expect(parseCli(["replay", "--once"])).toEqual({ kind: "command", name: "replay", options: { once: true } });
    expect(parseCli(["run", "--hours", "7", "--fresh"])).toEqual({ kind: "command", name: "run", options: { hours: "7", fresh: true } });
    expect(parseCli(["replay", "--once=yes"])).toMatchObject({ kind: "error" });
  });

  it.each([
    ["an unknown command", ["deploy"], "Unknown command: deploy"],
    ["an inherited object key", ["toString"], "Unknown command: toString"],
    ["an unknown global option", ["--nope"], "Unknown option: --nope"],
    ["another command's option", ["status", "--hours", "2"], "--hours"],
    ["a missing option value", ["run", "--hours"], "--hours"],
    ["an extra positional", ["run", "extra"], "extra"],
    ["a missing action", ["schedule"], "install, remove, status, tick"],
    ["an unknown action", ["schedule", "start"], "start"],
    ["a second argument", ["retry", "abc1234", "def5678"], "takes one sha; got \"abc1234 def5678\""],
    ["a second action", ["schedule", "status", "remove"], "status remove"],
  ])("rejects %s", (_label, argv, message) => {
    expect(parseCli(argv)).toEqual({
      kind: "error",
      message: expect.stringContaining(message) as string,
    });
  });
});

describe("helpText", () => {
  it("lists every command", () => {
    for (const name of Object.keys(COMMANDS)) expect(helpText()).toContain(`  ${name}`);
  });
});
