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

/** One place where a file changed, without context lines. */
export interface Hunk {
  /** The first added line in the new version. */
  start: number;
  /** The text of the lines, without the sign in front. */
  removed: string[];
  added: string[];
}

/** The path in a `---` or `+++` line. git ends the line with a tab when the path contains a space. */
function headerPath(line: string): string {
  return unquote(line.slice(4).replace(/\t$/, "")).replace(/^[ab]\//, "");
}

/**
 * Changed text per path from `git diff -U0` output with the default quoting. A deleted file is under
 * its old path. A file that became a symbolic link is in the output twice; its hunks are joined.
 */
export function parseHunks(patch: string): Map<string, Hunk[]> {
  const byPath = new Map<string, Hunk[]>();
  let hunks: Hunk[] = [];
  let hunk: Hunk = { start: 0, removed: [], added: [] };
  let oldPath = "";
  // Lines left in the current hunk: their text can look like a header.
  let body = 0;
  for (const line of patch.split("\n")) {
    if (body > 0) {
      if (line.startsWith("\\")) continue;
      body -= 1;
      (line.startsWith("-") ? hunk.removed : hunk.added).push(line.slice(1));
      continue;
    }
    if (line.startsWith("--- ")) oldPath = headerPath(line);
    if (line.startsWith("+++ ")) {
      const path = line === "+++ /dev/null" ? oldPath : headerPath(line);
      hunks = byPath.get(path) ?? [];
      byPath.set(path, hunks);
      continue;
    }
    const header = HUNK.exec(line);
    if (header === null) continue;
    hunk = { start: Number(header[2]), removed: [], added: [] };
    hunks.push(hunk);
    body = Number(header[1] ?? 1) + Number(header[3] ?? 1);
  }
  return byPath;
}

/** Changed lines per path from `git diff -U0` output with the default quoting. */
export function parseRanges(patch: string): Map<string, LineRange[]> {
  const rangesOf = (hunks: readonly Hunk[]): LineRange[] =>
    hunks.filter(({ added }) => added.length > 0).map(({ start, added }) => ({ start, end: start + added.length - 1 }));
  return new Map([...parseHunks(patch)].map(([path, hunks]) => [path, rangesOf(hunks)]));
}

type FileChange = Omit<ChangedFile, "ranges">;

/** A changed file with the text of its changes. */
export interface FileText extends FileChange {
  /** Empty for binary files. */
  hunks: Hunk[];
  isBinary: boolean;
}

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

const PATCH = ["-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv"];

/** diff-tree is `git diff` for two commits without the user's display settings. */
function diffTree(git: Git, from: string, to: string, format: readonly string[]): Promise<string> {
  return git.run(["diff-tree", "-r", "--find-renames", ...format, "--end-of-options", from, to, "--"]);
}

/** The files that differ between two commits, with the changed lines in `to`. */
export async function diffFiles(git: Git, from: string, to: string): Promise<ChangedFile[]> {
  const files = parseNameStatus(await diffTree(git, from, to, ["--name-status", "-z"]));
  const ranges = parseRanges(await diffTree(git, from, to, PATCH));
  return files.map((file) => ({ ...file, ranges: ranges.get(file.path) ?? [] }));
}

/** `--numstat -z` has no line counts for a binary file. The path of a renamed one is not in this set. */
const BINARY = "-\t-\t";

/** The same files with the removed and added text. */
export async function diffText(git: Git, from: string, to: string): Promise<FileText[]> {
  const files = parseNameStatus(await diffTree(git, from, to, ["--name-status", "-z"]));
  const counts = (await diffTree(git, from, to, ["--numstat", "-z"])).split("\0");
  const binary = new Set(counts.filter((field) => field.startsWith(BINARY)).map((field) => field.slice(BINARY.length)));
  const hunks = parseHunks(await diffTree(git, from, to, PATCH));
  return files.map((file) => ({ ...file, hunks: hunks.get(file.path) ?? [], isBinary: binary.has(file.path) }));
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
