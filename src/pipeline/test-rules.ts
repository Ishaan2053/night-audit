import type { FileText, Hunk, TestPaths } from "../git/diff.ts";

const MAX_LINE_LENGTH = 120;
const MAX_LISTED = 5;

interface ImportStatement {
  module: string;
  names: string[];
}

/** What has to be known about a language to judge changed test code. */
interface Language {
  /** Added lines that can switch tests off or replace what they test. */
  forbidden: readonly RegExp[];
  importStart: RegExp;
  lineComment: RegExp;
  /** Reads a whole import statement on one line. Undefined when it is not complete. */
  parseImport(text: string): ImportStatement | undefined;
  /** Added lines that are refused because of the lines around them or the old file. */
  inContext(added: readonly string[], before: string): string[];
}

function splitNames(text: string): string[] {
  return text
    .split(",")
    .map((name) => name.trim().replace(/\s+/g, " "))
    .filter((name) => name !== "");
}

function parseScriptImport(text: string): ImportStatement | undefined {
  const match = /^import\b(.*?)(["'])([^"']+)\2\s*;?$/.exec(text);
  if (match === null) return undefined;
  const clause = (match[1] ?? "").trim().replace(/\bfrom$/, "").trim();
  const isType = /^type\s+\S/.test(clause);
  const names = clause.replace(/^type\s+(?=\S)/, "");
  const inBraces = /\{([^}]*)\}/.exec(names)?.[1] ?? "";
  const outside = splitNames(names.replace(/\{[^}]*\}/, "")).map((name) => `default ${name}`);
  return {
    module: match[3] ?? "",
    names: [...outside, ...splitNames(inBraces)].map((name) => (isType ? `type ${name}` : name)),
  };
}

function parsePythonImport(text: string): ImportStatement | undefined {
  if (text.endsWith("\\") || (text.includes("(") && !text.includes(")"))) return undefined;
  const match = /^(?:from\s+(\S+)\s+)?import\b(.+)$/.exec(text);
  if (match === null) return undefined;
  return { module: match[1] ?? "", names: splitNames((match[2] ?? "").replace(/[()\\]/g, " ")) };
}

/** Comments that end and strings, in which a comment sign means nothing: `"src/*.ts"`. */
const CLOSED_TEXT =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`/g;

function unclosedComment(added: readonly string[]): string[] {
  const rest = added.join("\n").replace(CLOSED_TEXT, (text) => text.replace(/[^\n]/g, ""));
  const index = rest.split("\n").findIndex((line) => line.includes("/*"));
  return index === -1 ? [] : added.slice(index, index + 1);
}

/** The indentation and the name of a Python test. A second one replaces the first without a word. */
function pythonTest(line: string): string | undefined {
  const match = /^(\s*)(?:async\s+)?def\s+(test\w*)/.exec(line);
  return match === null ? undefined : `${match[1] ?? ""}${match[2] ?? ""}`;
}

function redefinedTests(added: readonly string[], before: string): string[] {
  const existing = new Set(before.split("\n").map(pythonTest));
  return added.filter((line) => {
    const test = pythonTest(line);
    return test !== undefined && existing.has(test);
  });
}

const SCRIPT: Language = {
  forbidden: [
    /\.\s*(?:skip|skipIf|runIf|todo|only|fails|failing)\b/,
    /\bx(?:it|test|describe)\b/,
    /\breturn\s*;/,
    // Without a semicolon, the end of the line ends the statement too.
    /(?:^|[;{})]|\belse)\s*return\s*(?:$|\}|\/\/)/,
    /\bif\s*\(\s*(?:false|0)\s*\)/,
    /\b(?:vi|jest)\s*\.\s*mock\b/,
    /\b(?:doMock|stubGlobal)\b/,
  ],
  importStart: /^\s*import\b(?!\s*[.(])/,
  lineComment: /(?:^|\s)\/\/.*$/,
  parseImport: parseScriptImport,
  inContext: unclosedComment,
};

const PYTHON: Language = {
  forbidden: [
    /\bpytest\s*\.\s*(?:skip|xfail|importorskip)\b/,
    /\bmark\s*\.\s*(?:skip|skipif|xfail)\b/,
    /\bpytestmark\b/,
    /\b__test__\b/,
    /(?:^|[:;])\s*return\s*(?:$|[;#])/,
    /\bif\s*\(?\s*False\b/,
  ],
  importStart: /^\s*(?:from\s+\S+\s+)?import\b/,
  lineComment: /#.*$/,
  parseImport: parsePythonImport,
  inContext: redefinedTests,
};

/** Snapshots and data files have no language. Only the rule about removed lines holds for them. */
function languageOf(path: string): Language | undefined {
  if (path.endsWith(".py")) return PYTHON;
  return /\.[cm]?[jt]sx?$/.test(path) ? SCRIPT : undefined;
}

interface PlacedImport extends ImportStatement {
  indentation: string;
  /** Number of lines. */
  length: number;
}

/** The import statement that starts at a line, which can end some lines further on. */
function importAt(lines: readonly string[], start: number, language: Language): PlacedImport | undefined {
  const first = lines[start] ?? "";
  if (!language.importStart.test(first)) return undefined;
  let text = "";
  for (let index = start; index < lines.length; index += 1) {
    text = `${text} ${(lines[index] ?? "").replace(language.lineComment, "").trim()}`.trim();
    const statement = language.parseImport(text);
    if (statement !== undefined) return { ...statement, indentation: /^\s*/.exec(first)?.[0] ?? "", length: index - start + 1 };
  }
  return undefined;
}

/** Whether an import brings in everything that the old one did. A value can also be used as a type. */
function covers(added: PlacedImport, old: PlacedImport): boolean {
  const names = new Set(added.names);
  return (
    added.module === old.module &&
    added.indentation === old.indentation &&
    old.names.every((name) => names.has(name) || names.has(name.replace(/^type /, "")))
  );
}

/** The removed lines, without imports that are still there with at least the same names. */
function withoutExtendedImports({ removed, added }: Hunk, language: Language): string[] {
  const imports = added.map((_line, index) => importAt(added, index, language)).filter((found) => found !== undefined);
  const lines: string[] = [];
  for (let index = 0; index < removed.length; ) {
    const old = importAt(removed, index, language);
    if (old !== undefined && imports.some((candidate) => covers(candidate, old))) {
      index += old.length;
    } else {
      lines.push(removed[index] ?? "");
      index += 1;
    }
  }
  return lines;
}

/** A new last item in a list gives the line before it a comma. */
function comparable(line: string): string {
  return line.trimEnd().replace(/,$/, "");
}

/**
 * Looks for the removed lines, in order, among the added ones. `missing` are those that are not there.
 * `fresh` is the added text between the ones that are, so a comment around an old line is not closed.
 */
function compare(removed: readonly string[], added: readonly string[]): { missing: string[]; fresh: string[][] } {
  const missing: string[] = [];
  const fresh: string[][] = [];
  let next = 0;
  for (const line of removed) {
    const index = added.findIndex((candidate, at) => at >= next && comparable(candidate) === comparable(line));
    if (index === -1) {
      missing.push(line);
      continue;
    }
    fresh.push(added.slice(next, index));
    next = index + 1;
  }
  return { missing, fresh: [...fresh, added.slice(next)] };
}

function hunkProblems(hunk: Hunk, before: string, language: Language | undefined): string[] {
  if (language === undefined) return compare(hunk.removed, hunk.added).missing;
  const { missing, fresh } = compare(withoutExtendedImports(hunk, language), hunk.added);
  const refused = fresh.flatMap((lines) => [
    ...lines.filter((line) => language.forbidden.some((pattern) => pattern.test(line))),
    ...language.inContext(lines, before),
  ]);
  return [...missing, ...refused];
}

const SETUP_FILE = /(?:^|[/._-])(?:global-?)?setup(?:-?(?:tests?|files?|env|vitest|jest))?\.[cm]?[jt]sx?$/i;

/** Whether a file changes tests in other files: shared fixtures, setup code and module mocks. */
function isSharedSetup(path: string): boolean {
  return /(?:^|\/)(?:conftest\.py$|__mocks__\/)/.test(path) || SETUP_FILE.test(path);
}

/**
 * What a diff does to the tests that were there before, as `file: line`. Empty when it only adds to
 * them. `before` is the old text of the file; only the rules for Python need it.
 */
export function testProblems(file: FileText, before: string, adapter: TestPaths): string[] {
  const { path, previousPath = path, status, hunks, isBinary } = file;
  if (status === "added") {
    return adapter.isTestPath(path) && isSharedSetup(path) ? [`${path}: new setup for other tests`] : [];
  }
  if (!adapter.isTestPath(previousPath)) return [];
  if (status === "deleted") return [`${path}: deleted`];
  if (status === "renamed") return [`${previousPath}: renamed to ${path}`];
  if (isBinary) return [`${path}: binary`];
  const language = languageOf(path);
  const lines = new Set(hunks.flatMap((hunk) => hunkProblems(hunk, before, language)));
  return [...lines].map((line) => `${path}: ${line.trim().slice(0, MAX_LINE_LENGTH) || "(empty line)"}`);
}

/** The reason to refuse a change with these problems. */
export function describeTestProblems(problems: readonly string[]): string {
  const more = problems.length - MAX_LISTED;
  const listed = problems.slice(0, MAX_LISTED).join(", ");
  return `Tirion changed existing tests: ${listed}${more > 0 ? ` and ${String(more)} more` : ""}`;
}
