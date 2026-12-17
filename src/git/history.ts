import { parsePerson, type Authorship, type Person } from "./authorship.ts";
import type { Git } from "./command.ts";
import { diffFiles, type ChangedFile } from "./diff.ts";

export interface CommitInfo extends Authorship {
  sha: string;
  subject: string;
}

/**
 * Commits on `branch` after `sha`, oldest first. Only first parents are followed, so a merged
 * branch counts as the one commit that merged it.
 */
export async function commitsAfter(git: Git, sha: string, branch = "main"): Promise<string[]> {
  const range = `${sha}..${branch}`;
  const stdout = await git.run(["rev-list", "--first-parent", "--reverse", "--end-of-options", range, "--"]);
  return stdout.split("\n").filter((line) => line !== "");
}

async function firstParent(git: Git, sha: string): Promise<string | undefined> {
  const stdout = await git.run(["rev-list", "--parents", "--max-count=1", "--end-of-options", sha, "--"]);
  return stdout.trim().split(" ")[1];
}

/** What a commit changed on its branch: a merge is compared with its first parent. */
export async function changedFiles(git: Git, sha: string): Promise<ChangedFile[]> {
  const base = (await firstParent(git, sha)) ?? (await git.run(["hash-object", "-t", "tree", "/dev/null"])).trim();
  return diffFiles(git, base, sha);
}

const LOG_FORMAT = "%H%x00%an%x00%ae%x00%s%x00%(trailers:key=Co-authored-by,valueonly,unfold)%x00%b%x00";
const LOG_FIELDS = 6;

/** `autobuild.sh` writes this line into its commits instead of a co-author trailer. */
const BUILT_BY_TIRION = /^Implemented by Tirion \(headless\)/m;
const TIRION: Person = { name: "Tirion", email: "" };

function readCoAuthors(trailers: string, body: string): Person[] {
  const coAuthors = trailers.split("\n").filter((line) => line.trim() !== "").map(parsePerson);
  const isNamed = coAuthors.some(({ name }) => name.toLowerCase() === TIRION.name.toLowerCase());
  return BUILT_BY_TIRION.test(body) && !isNamed ? [...coAuthors, TIRION] : coAuthors;
}

function parseLog(stdout: string): CommitInfo[] {
  const fields = stdout.split("\0");
  const commits: CommitInfo[] = [];
  for (let i = 0; i + LOG_FIELDS <= fields.length; i += LOG_FIELDS) {
    const [sha = "", name = "", email = "", subject = "", trailers = "", body = ""] = fields.slice(i, i + LOG_FIELDS);
    commits.push({ sha: sha.trim(), subject, author: { name, email }, coAuthors: readCoAuthors(trailers, body) });
  }
  return commits;
}

function identity({ name, email }: Person): string {
  return (email || name).toLowerCase();
}

/** Subject and authors of a commit; a merge includes the authors of the commits it merged. */
export async function readCommit(git: Git, sha: string): Promise<CommitInfo> {
  const parent = await firstParent(git, sha);
  const range = parent === undefined ? sha : `${parent}..${sha}`;
  const stdout = await git.run(["log", "--topo-order", `--format=${LOG_FORMAT}`, "--end-of-options", range, "--"]);
  const [commit, ...merged] = parseLog(stdout);
  if (commit === undefined) throw new Error(`git log returned nothing for ${sha}`);

  const others = [...commit.coAuthors, ...merged.flatMap(({ author, coAuthors }) => [author, ...coAuthors])];
  const unique = new Map<string, Person>();
  for (const person of others) {
    const key = identity(person);
    if (key !== identity(commit.author) && !unique.has(key)) unique.set(key, person);
  }
  return { ...commit, coAuthors: [...unique.values()] };
}
