/** Shown instead of a message that says nothing. */
export const NO_MESSAGE = "the test runner gave no message";

const STACK_LINE = /^\s+at /;
/** Code of a package or of Node itself, such as `(node:internal/process/task_queues:95:5)`. */
const FOREIGN = /\/node_modules\/|\(node:|at (?:async )?node:/;
/** A worktree of Night Audit, up to the path inside the repository. Only where a path starts. */
const WORKTREE = /(?<![^\s("'`=:,[])(?:file:\/\/)?(?:\/[^\s/()]+)*\/\.nightaudit\/worktrees\/[^\s/()]+\//g;
/** What is left when a runner lost the message: nothing, a bare `Error`, or Vitest's placeholder. */
const ARTEFACT = /^(?:Error:?)?\s*(?:STACK_TRACE_ERROR)?$/;

/** The ledger keeps only the start of an output, so its last line can end anywhere. */
function isCutStackLine(line: string): boolean {
  return STACK_LINE.test(line) && /[(/]/.test(line) && !/(?:\)|:\d+)$/.test(line.trimEnd());
}

/**
 * The output of a failed test for a person: without stack lines of packages and of Node, with paths
 * relative to the repository, and with `NO_MESSAGE` when the runner's message says nothing.
 */
export function readableOutput(output: string): string {
  const lines = output.split("\n");
  const kept = lines.filter((line, index) => {
    if (!STACK_LINE.test(line)) return true;
    return !FOREIGN.test(line) && !(index === lines.length - 1 && isCutStackLine(line));
  });
  const stack = kept.filter((line) => STACK_LINE.test(line));
  const message = kept.filter((line) => !STACK_LINE.test(line)).join("\n");
  const shown = ARTEFACT.test(message.trim()) ? [NO_MESSAGE, ...stack] : kept;
  return shown.join("\n").replaceAll(WORKTREE, "");
}
