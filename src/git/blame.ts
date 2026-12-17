import type { Git } from "./command.ts";
import type { LineRange } from "./diff.ts";

function toRanges(lines: readonly number[]): LineRange[] {
  const ranges: LineRange[] = [];
  for (const line of [...lines].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last?.end === line - 1) last.end = line;
    else ranges.push({ start: line, end: line });
  }
  return ranges;
}

/**
 * The lines of a file at commit `at` that come from the commit `sha`, so that the line numbers
 * are right when later commits moved or replaced some. Undefined when the file is gone. Only
 * first parents are followed: lines of a merged branch come from the merge.
 */
export async function linesFrom(git: Git, sha: string, path: string, at: string): Promise<LineRange[] | undefined> {
  const listed = await git.run(["ls-tree", "--name-only", "-z", at, "--", path]);
  if (listed === "") return undefined;
  // The empty name clears the list of ignored commits that the user may have set.
  const stdout = await git.run(["blame", "--porcelain", "--first-parent", "--ignore-revs-file=", at, "--", path]);
  // Lines of the file itself start with a tab.
  const lines = [...stdout.matchAll(/^([0-9a-f]{40}) \d+ (\d+)/gm)];
  return toRanges(lines.filter(([, commit]) => commit === sha).map(([, , line]) => Number(line)));
}
