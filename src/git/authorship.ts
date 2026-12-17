export interface Person {
  name: string;
  email: string;
}

export interface Authorship {
  author: Person;
  /** From `Co-authored-by` trailers; for a merge also everyone who wrote a merged commit. */
  coAuthors: readonly Person[];
}

/** Addresses that coding agents commit or sign with. */
const AGENT_EMAILS = [
  /^noreply@anthropic\.com$/,
  /^(?:codex|noreply)@openai\.com$/,
  /^cursoragent@cursor\.com$/,
  /^(?:noreply|aider)@aider\.chat$/,
  /^openhands@all-hands\.dev$/,
  /^(?:\d+\+)?copilot@users\.noreply\.github\.com$/,
  /\[bot\]@users\.noreply\.github\.com$/,
];

/**
 * Names that only an agent uses. "Claude", "Devin" and "Jules" alone are also names of
 * people, so those agents are recognised by address, model name or `[bot]`.
 */
const AGENT_NAMES = [
  /\[bot\]$/,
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

function isAgent({ name, email }: Person): boolean {
  const [lowerName, lowerEmail] = [name.trim().toLowerCase(), email.trim().toLowerCase()];
  return (
    AGENT_EMAILS.some((pattern) => pattern.test(lowerEmail)) || AGENT_NAMES.some((pattern) => pattern.test(lowerName))
  );
}

/** A guess: an agent that leaves no trace in the commit counts as a person. */
export function isAgentAuthored({ author, coAuthors }: Authorship): boolean {
  return [author, ...coAuthors].some(isAgent);
}

/** Reads `Name <email>`, the value of a `Co-authored-by` trailer. */
export function parsePerson(value: string): Person {
  const open = value.lastIndexOf("<");
  if (open === -1) return { name: value.trim(), email: "" };
  return { name: value.slice(0, open).trim(), email: value.slice(open + 1).replace(">", "").trim() };
}
