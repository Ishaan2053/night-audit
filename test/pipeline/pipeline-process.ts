// Run as a separate process by restart.test.ts:
// node pipeline-process.ts <clone> <origin> <event at which the process is killed> [broken-install|red-ci|none] [hours]
import { BrokenInstall, redUntilRepaired, World } from "./world.ts";

const [clone, origin, killAt, fault, hours] = process.argv.slice(2);
if (clone === undefined || origin === undefined || killAt === undefined) {
  throw new Error("usage: pipeline-process.ts <clone> <origin> <event> [broken-install|red-ci|none] [hours]");
}

const world = new World(clone, origin);
if (fault === "broken-install") world.adapter = (dir) => new BrokenInstall(dir);
if (fault === "red-ci") redUntilRepaired(world, "ci");
world.onEvent = (event) => {
  if (event.endsWith(killAt)) process.kill(process.pid, "SIGKILL");
};
const { code, err } = await world.run(hours === undefined ? {} : { hours });
console.error(err.join("\n"));
process.exitCode = code;
