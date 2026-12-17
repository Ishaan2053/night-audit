// `nightaudit drill` starts this in the clone of its fixture: the real `nightaudit run` with fake services.
// node fixture-process.ts <fixture directory> <milliseconds that the Fixer works>
import { runRun } from "../cli/run.ts";
import { fixtureOverrides } from "./fixture.ts";

const [dir = "", fixerMs = ""] = process.argv.slice(2);
const output = {
  out: (line: string): void => {
    console.log(line);
  },
  err: (line: string): void => {
    console.error(line);
  },
};
// No environment: the drill needs no secret.
process.exitCode = await runRun(process.cwd(), {}, {}, output, fixtureOverrides(dir, Number(fixerMs)));
