export interface Person {
  name: string;
  email: string;
}

export interface Authorship {
  author: Person;
  /** From `Co-authored-by` trailers; for a merge also everyone who wrote a merged commit. */
  coAuthors: readonly Person[];
}

/** Who wrote a commit: a coding agent, another bot such as Renovate, or a person. */
export type AuthorKind = "agent" | "bot" | "human";

/** Addresses that coding agents commit or sign with. */
const AGENT_EMAILS = [
  /^noreply@anthropic\.com$/,
  /^(?:codex|noreply)@openai\.com$/,
  /^cursoragent@cursor\.com$/,
  /^(?:noreply|aider)@aider\.chat$/,
  /^openhands@all-hands\.dev$/,
  /^(?:\d+\+)?copilot@users\.noreply\.github\.com$/,
];

/** The GitHub apps of coding agents. Any other `[bot]` is a bot, such as Renovate or Dependabot. */
const AGENT_BOTS =
  /^(?:copilot-swe-agent|claude|chatgpt-codex-connector|cursor|devin-ai-integration|google-labs-jules|openhands-agent)\[bot\]$/;

/** `login` from GitHub's address `[id+]login@users.noreply.github.com`. */
const GITHUB_NOREPLY = /^(?:\d+\+)?(.+)@users\.noreply\.github\.com$/;

const BOT = /\[bot\]$/;

/**
 * Names that only an agent uses. "Claude", "Devin" and "Jules" alone are also names of
 * people, so those agents are recognised by address, model name or their GitHub app.
 */
const AGENT_NAMES = [
  AGENT_BOTS,
  /\(aider\)$/,
  /^claude (?:code|opus|sonnet|haiku)\b/,
  /^(?:github )?copilot$/,
  /^copilot-swe-agent$/,
  /^(?:openai )?codex$/,
  /^cursor(?: ?agent)?$/,
  /^devin[ -]ai\b/,
  /^gemini(?: cli|[ -]code[ -]assist)$/,
  /^(?:aider|openhands|tirion)$/,
];

function kindOf({ name, email }: Person): AuthorKind {
  const [lowerName, lowerEmail] = [name.trim().toLowerCase(), email.trim().toLowerCase()];
  const login = GITHUB_NOREPLY.exec(lowerEmail)?.[1] ?? "";
  if (AGENT_EMAILS.some((pattern) => pattern.test(lowerEmail))) return "agent";
  if (AGENT_BOTS.test(login) || AGENT_NAMES.some((pattern) => pattern.test(lowerName))) return "agent";
  return BOT.test(lowerName) || BOT.test(login) ? "bot" : "human";
}

/**
 * A guess: an agent that leaves no trace in the commit counts as a person. A commit with an agent as
 * author or co-author is the agent's; otherwise a bot as author makes it a bot's.
 */
export function authorKind({ author, coAuthors }: Authorship): AuthorKind {
  if ([author, ...coAuthors].some((person) => kindOf(person) === "agent")) return "agent";
  return kindOf(author);
}

/** Reads `Name <email>`, the value of a `Co-authored-by` trailer. */
export function parsePerson(value: string): Person {
  const open = value.lastIndexOf("<");
  if (open === -1) return { name: value.trim(), email: "" };
  return { name: value.slice(0, open).trim(), email: value.slice(open + 1).replace(">", "").trim() };
}
