// Run as a separate process by restart.test.ts:
// node pipeline-process.ts <clone> <origin> <event at which the process is killed> [broken-install]
import { BrokenInstall, World } from "./world.ts";

const [clone, origin, killAt, fault] = process.argv.slice(2);
if (clone === undefined || origin === undefined || killAt === undefined) {
  throw new Error("usage: pipeline-process.ts <clone> <origin> <event> [broken-install]");
}

const world = new World(clone, origin);
if (fault === "broken-install") world.adapter = (dir) => new BrokenInstall(dir);
world.onEvent = (event) => {
  if (event.endsWith(killAt)) process.kill(process.pid, "SIGKILL");
};
const { code, err } = await world.run();
console.error(err.join("\n"));
process.exitCode = code;
