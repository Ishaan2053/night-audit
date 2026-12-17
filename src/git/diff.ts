import type { Git } from "./command.ts";

/** Lines in the new version of a file, counted from 1, both ends included. */
export interface LineRange {
  start: number;
  end: number;
}

export interface ChangedFile {
  path: string;
  /** The path before a rename. */
  previousPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  /** Added and modified lines. Empty when lines were only removed, and for binary files. */
  ranges: LineRange[];
}

/** The part of a language adapter that `isTestOnlyDiff` needs. */
export interface TestPaths {
  isTestPath(path: string): boolean;
}

const ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
};

/** Undoes git's quoting of unusual paths: C escapes, with other bytes in octal. */
function unquote(path: string): string {
  if (!path.startsWith('"')) return path;
  const bytes = path
    .slice(1, -1)
    .replace(/\\([0-7]{3}|.)/g, (_match, code: string) =>
      code.length === 3 ? String.fromCharCode(Number.parseInt(code, 8)) : (ESCAPES[code] ?? code),
    );
  return Buffer.from(bytes, "latin1").toString("utf8");
}

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Changed lines per path from `git diff -U0` output with the default quoting. */
export function parseRanges(patch: string): Map<string, LineRange[]> {
  const byPath = new Map<string, LineRange[]>();
  let ranges: LineRange[] = [];
  // Lines left in the current hunk: their text can look like a header.
  let body = 0;
  for (const line of patch.split("\n")) {
    if (body > 0) {
      if (!line.startsWith("\\")) body -= 1;
      continue;
    }
    if (line.startsWith("+++ ")) {
      ranges = [];
      // git ends the line with a tab when the path contains a space.
      byPath.set(unquote(line.slice(4).replace(/\t$/, "")).replace(/^b\//, ""), ranges);
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk === null) continue;
    const start = Number(hunk[2]);
    const added = Number(hunk[3] ?? 1);
    body = Number(hunk[1] ?? 1) + added;
    if (added > 0) ranges.push({ start, end: start + added - 1 });
  }
  return byPath;
}

type FileChange = Omit<ChangedFile, "ranges">;

/** Reads `--name-status -z`: a status, then one path, or two for a rename. */
function parseNameStatus(stdout: string): FileChange[] {
  const fields = stdout.split("\0");
  const files: FileChange[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const status = fields[i] ?? "";
    const path = fields[i + 1] ?? "";
    if (status.startsWith("R")) {
      files.push({ path: fields[i + 2] ?? "", previousPath: path, status: "renamed" });
      i += 3;
      continue;
    }
    const kinds: Readonly<Record<string, FileChange["status"]>> = { A: "added", D: "deleted" };
    files.push({ path, status: kinds[status] ?? "modified" });
    i += 2;
  }
  return files;
}

/** The files that differ between two commits, with the changed lines in `to`. */
export async function diffFiles(git: Git, from: string, to: string): Promise<ChangedFile[]> {
  // diff-tree is `git diff` for two commits without the user's display settings.
  const diff = (...format: string[]): Promise<string> =>
    git.run(["diff-tree", "-r", "--find-renames", ...format, "--end-of-options", from, to, "--"]);
  const files = parseNameStatus(await diff("--name-status", "-z"));
  const ranges = parseRanges(await diff("-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv"));
  return files.map((file) => ({ ...file, ranges: ranges.get(file.path) ?? [] }));
}

/** Every path a diff touches, including where a renamed file came from. */
export function touchedPaths(files: readonly ChangedFile[]): string[] {
  return files.flatMap(({ path, previousPath }) => (previousPath === undefined ? [path] : [previousPath, path]));
}

/**
 * Whether a diff touches tests and nothing else. Pass the result of `touchedPaths`. An empty
 * diff is not a test-only diff.
 */
export function isTestOnlyDiff(paths: readonly string[], adapter: TestPaths): boolean {
  return paths.length > 0 && paths.every((path) => adapter.isTestPath(path));
}
