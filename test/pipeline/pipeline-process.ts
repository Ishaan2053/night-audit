// Run as a separate process by restart.test.ts:
// node pipeline-process.ts <clone> <origin> <event at which the process is killed>
import { World } from "./world.ts";

const [clone, origin, killAt] = process.argv.slice(2);
if (clone === undefined || origin === undefined || killAt === undefined) {
  throw new Error("usage: pipeline-process.ts <clone> <origin> <event>");
}

const world = new World(clone, origin);
world.onEvent = (event) => {
  if (event.endsWith(killAt)) process.kill(process.pid, "SIGKILL");
};
const { code, err } = await world.run();
console.error(err.join("\n"));
process.exitCode = code;
