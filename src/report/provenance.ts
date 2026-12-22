import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NightAuditConfig } from "../config/schema.ts";

/** What made a report or run log. Anything that could not be read is left out. */
export interface Provenance {
  nightAudit?: string;
  /** Short SHA of this package, only when it runs from a git checkout. */
  commit?: string;
  tirion?: string;
  /** The model that `nightaudit.yml` sets for Tirion. */
  tirionModel?: string;
  omega?: string;
  /** Such as `claude-plan (sonnet)` or `none`. */
  model: string;
}

/** Every child process gets this timeout. */
export const PROBE_TIMEOUT_MS = 5000;

export interface ProbeRunOptions {
  cwd?: string;
  /** Milliseconds, after which the child is killed. */
  timeout: number;
}

/** Everything that reads the machine, so that tests can fake it. */
export interface ProvenanceProbes {
  agents: Pick<NightAuditConfig["agents"], "model" | "claudeModel">;
  tirion: NightAuditConfig["tirion"];
  /** The folder of this package, with its `package.json`. */
  packageDir: string;
  /** The text of a file; throws when it cannot be read. */
  readText: (path: string) => string;
  exists: (path: string) => boolean;
  /** The folders where `require` would look for a package, as `createRequire(import.meta.url)` sees them. */
  modulePaths: (name: string) => readonly string[];
  /** Runs a program with an argument array; its standard output. Throws on failure. */
  run: (file: string, args: readonly string[], options: ProbeRunOptions) => string;
}

const OMEGA = "@future-agi/omega-core";
/** Only plain version characters: the line is shown as text in Markdown and HTML. */
const VERSION = /^[\w.+-]{1,64}$/;

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function clean(value: unknown): string | undefined {
  return typeof value === "string" && VERSION.test(value.trim()) ? value.trim() : undefined;
}

function manifestVersion(probes: ProvenanceProbes, path: string): string | undefined {
  return attempt(() => clean((JSON.parse(probes.readText(path)) as { version?: unknown }).version));
}

/** The package's `exports` has no `./package.json` and no `require` condition, so it is found by its folder. */
function omegaVersion(probes: ProvenanceProbes): string | undefined {
  const dirs = attempt(() => probes.modulePaths(OMEGA)) ?? [];
  const manifest = dirs.map((dir) => join(dir, OMEGA, "package.json")).find((path) => probes.exists(path));
  return manifest === undefined ? undefined : manifestVersion(probes, manifest);
}

function commitOf(probes: ProvenanceProbes): string | undefined {
  // Installed under `node_modules` of some project, git would name that project's commit.
  if (!probes.exists(join(probes.packageDir, ".git"))) return undefined;
  const args = ["rev-parse", "--short", "HEAD"];
  return attempt(() => clean(probes.run("git", args, { cwd: probes.packageDir, timeout: PROBE_TIMEOUT_MS })));
}

/** `tirion 0.5.0.983+a793bae22837`: the second word of the first line. */
function tirionVersion(probes: ProvenanceProbes): string | undefined {
  const output = attempt(() => probes.run("tirion", ["--version"], { timeout: PROBE_TIMEOUT_MS }));
  const [first = ""] = (output ?? "").split("\n");
  const words = first.trim().split(/\s+/);
  return clean(words[0]?.toLowerCase() === "tirion" ? words[1] : words[0]);
}

function modelOf({ model, claudeModel }: ProvenanceProbes["agents"]): string {
  return model === "none" ? "none" : `${model} (${claudeModel})`;
}

/** Reads what made the night. Never throws; call it once per run. */
export function readProvenance(probes: ProvenanceProbes): Provenance {
  const parts = {
    nightAudit: manifestVersion(probes, join(probes.packageDir, "package.json")),
    commit: commitOf(probes),
    tirion: tirionVersion(probes),
    tirionModel: probes.tirion.model,
    omega: omegaVersion(probes),
  };
  const known = Object.entries(parts).filter(([, value]) => value !== undefined);
  return { ...(Object.fromEntries(known) as Partial<Provenance>), model: modelOf(probes.agents) };
}

/** The machine itself. `package.json` is two folders up, from `src/` and from `dist/`. */
export function systemProvenanceProbes({ agents, tirion }: Pick<ProvenanceProbes, "agents" | "tirion">): ProvenanceProbes {
  const require = createRequire(import.meta.url);
  return {
    agents,
    tirion,
    packageDir: dirname(dirname(dirname(fileURLToPath(import.meta.url)))),
    readText: (path) => readFileSync(path, "utf8"),
    exists: existsSync,
    modulePaths: (name) => require.resolve.paths(name) ?? [],
    run: (file, args, { cwd, timeout }) =>
      execFileSync(file, args, { cwd, timeout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
  };
}

/** Without the build metadata after `+`. */
function short(version: string): string {
  return version.split("+")[0] ?? version;
}

/** Such as `Tirion 0.5.0.983 (claude-opus-5-5)`. The model is known also when the version is not. */
function tirionPart({ tirion, tirionModel }: Provenance): string[] {
  if (tirion === undefined && tirionModel === undefined) return [];
  return [`Tirion${tirion === undefined ? "" : ` ${short(tirion)}`}${tirionModel === undefined ? "" : ` (${tirionModel})`}`];
}

/** One line, such as `Night Audit 0.1.0 (abc1234) · Tirion 0.5.0.983 · Omega 1.4.0 · agents: claude-plan (sonnet)`. */
export function formatProvenance(p: Provenance, { rebuilt = false }: { rebuilt?: boolean } = {}): string {
  const nightAudit = p.nightAudit === undefined ? [] : [`Night Audit ${p.nightAudit}${p.commit === undefined ? "" : ` (${p.commit})`}`];
  const parts = [
    ...nightAudit,
    ...tirionPart(p),
    ...(p.omega === undefined ? [] : [`Omega ${p.omega}`]),
    `agents: ${p.model}`,
  ];
  return `${parts.join(" · ")}${rebuilt ? " (rebuilt)" : ""}`;
}
