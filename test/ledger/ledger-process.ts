// Run as a separate process by ledger.test.ts: node ledger-process.ts <mode> <ledger path>
import { openLedger } from "../../src/ledger/ledger.ts";

const [mode, path] = process.argv.slice(2);
if (path === undefined) throw new Error("usage: ledger-process.ts <mode> <ledger path>");

function die(): never {
  process.kill(process.pid, "SIGKILL");
  throw new Error("still alive after SIGKILL");
}

try {
  const ledger = openLedger(path);
  if (mode === "die-in-step") {
    ledger.enqueue(["aaa"]);
    ledger.begin("aaa:mutator");
    die();
  }
  if (mode === "die-in-effect") await ledger.once("aaa:gatekeeper:pr", die, die);
  ledger.close();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
