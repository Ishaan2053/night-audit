import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderRunLog } from "../../src/heartbeat/run-log.ts";
import { buildReport } from "../../src/report/build.ts";
import { renderHtml } from "../../src/report/html.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import {
  formatProvenance,
  PROBE_TIMEOUT_MS,
  readProvenance,
  systemProvenanceProbes,
  type ProbeRunOptions,
  type ProvenanceProbes,
} from "../../src/report/provenance.ts";
import { renderSlack } from "../../src/report/slack.ts";
import { busyNight, NIGHT } from "./night-ledger.ts";

const PACKAGE = "/opt/night-audit";
const MODULES = ["/opt/night-audit/src/report/node_modules", "/opt/night-audit/node_modules"];
const OMEGA_MANIFEST = "/opt/night-audit/node_modules/@future-agi/omega-core/package.json";
const LINE = "Night Audit 0.1.0 (abc1234) · Tirion 0.5.0.983 · Omega 1.4.0 · agents: claude-plan (sonnet)";

interface Call {
  file: string;
  args: readonly string[];
  options: ProbeRunOptions;
}

function fakeProbes(more: { files?: Record<string, string>; programs?: Record<string, string>; calls?: Call[] } = {}): ProvenanceProbes {
  const files: Record<string, string> = {
    [join(PACKAGE, "package.json")]: '{"name":"night-audit","version":"0.1.0"}',
    [join(PACKAGE, ".git")]: "",
    [OMEGA_MANIFEST]: '{"version":"1.4.0"}',
    ...more.files,
  };
  const programs: Record<string, string> = { git: "abc1234\n", tirion: "tirion 0.5.0.983+a793bae22837\nmore\n", ...more.programs };
  return {
    agents: { model: "claude-plan", claudeModel: "sonnet" },
    tirion: {},
    packageDir: PACKAGE,
    readText: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    exists: (path) => path in files,
    modulePaths: () => MODULES,
    run: (file, args, options) => {
      more.calls?.push({ file, args, options });
      const output = programs[file];
      if (output === undefined) throw new Error(`spawn ${file} ENOENT`);
      return output;
    },
  };
}

describe("readProvenance", () => {
  it("reads all parts", () => {
    const p = readProvenance(fakeProbes());
    expect(p).toEqual({ nightAudit: "0.1.0", commit: "abc1234", tirion: "0.5.0.983+a793bae22837", omega: "1.4.0", model: "claude-plan (sonnet)" });
    expect(formatProvenance(p)).toBe(LINE);
    expect(formatProvenance(p, { rebuilt: true })).toBe(`${LINE} (rebuilt)`);
  });

  it("names the model of Tirion when it is set, also without a version", () => {
    const p = readProvenance({ ...fakeProbes(), tirion: { model: "acme/night-1" } });
    expect(p.tirionModel).toBe("acme/night-1");
    expect(formatProvenance(p)).toBe(LINE.replace("0.5.0.983", "0.5.0.983 (acme/night-1)"));
    const unknown = readProvenance({ ...fakeProbes({ programs: { tirion: "" } }), tirion: { model: "acme/night-1" } });
    expect(formatProvenance(unknown)).toContain(" · Tirion (acme/night-1) · ");
  });

  it("leaves out the commit without a git checkout, and does not ask git", () => {
    const calls: Call[] = [];
    const probes = fakeProbes({ calls });
    const p = readProvenance({ ...probes, exists: (path) => path !== join(PACKAGE, ".git") && probes.exists(path) });
    expect(p.commit).toBeUndefined();
    expect(calls.map(({ file }) => file)).toEqual(["tirion"]);
    expect(formatProvenance(p)).toBe("Night Audit 0.1.0 · Tirion 0.5.0.983 · Omega 1.4.0 · agents: claude-plan (sonnet)");
  });

  it("leaves Tirion out when it is missing or prints nonsense", () => {
    const missing = fakeProbes();
    const p = readProvenance({ ...missing, run: (file, args, options) => (file === "tirion" ? missing.run("none", args, options) : missing.run(file, args, options)) });
    expect(p.tirion).toBeUndefined();
    expect(formatProvenance(p)).toBe("Night Audit 0.1.0 (abc1234) · Omega 1.4.0 · agents: claude-plan (sonnet)");
    expect(readProvenance(fakeProbes({ programs: { tirion: "<b>oops</b> !\n" } })).tirion).toBeUndefined();
    expect(readProvenance(fakeProbes({ programs: { tirion: "0.6.0\n" } })).tirion).toBe("0.6.0");
  });

  it("never throws: what cannot be read is left out", () => {
    const broken: ProvenanceProbes = {
      ...fakeProbes(),
      readText: () => "{not json",
      modulePaths: () => {
        throw new Error("no paths");
      },
      run: () => {
        throw new Error("timed out");
      },
    };
    const p = readProvenance({ ...broken, agents: { model: "none", claudeModel: "sonnet" } });
    expect(p).toEqual({ model: "none" });
    expect(formatProvenance(p)).toBe("agents: none");
  });

  it("starts no child process without an argument array and a timeout", () => {
    const calls: Call[] = [];
    readProvenance(fakeProbes({ calls }));
    expect(calls).toEqual([
      { file: "git", args: ["rev-parse", "--short", "HEAD"], options: { cwd: PACKAGE, timeout: PROBE_TIMEOUT_MS } },
      { file: "tirion", args: ["--version"], options: { timeout: PROBE_TIMEOUT_MS } },
    ]);
    expect(PROBE_TIMEOUT_MS).toBe(5000);
  });

  it("reads this package and its Omega from the machine", () => {
    const probes = systemProvenanceProbes({ agents: { model: "none", claudeModel: "sonnet" }, tirion: {} });
    const p = readProvenance({ ...probes, run: () => "" });
    expect(p.nightAudit).toMatch(/^\d+\.\d+\.\d+/);
    expect(p.omega).toMatch(/^\d+\.\d+\.\d+/);
    expect(probes.run(process.execPath, ["-e", "process.stdout.write('ok')"], { timeout: PROBE_TIMEOUT_MS })).toBe("ok");
    expect(() => probes.run(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { timeout: 200 })).toThrow();
  });
});

describe("the line of what made it", () => {
  it("ends the Markdown report, busy or quiet", () => {
    for (const entries of [busyNight(), []]) {
      const md = renderMarkdown(buildReport(entries, NIGHT), { provenance: LINE });
      expect(md.trimEnd().split("\n").at(-1)).toBe(`<sub>${LINE}</sub>`);
    }
  });

  it("is in the footer of the HTML page, escaped, and not in Slack", () => {
    const report = buildReport(busyNight(), NIGHT);
    const html = renderHtml(report, { provenance: `${LINE} <b>` });
    expect(html).toMatch(/<footer class="provenance"[^>]*><small>Night Audit 0\.1\.0 \(abc1234\) · .+ &lt;b&gt;<\/small><\/footer>\n<\/body>/);
    expect(renderHtml(buildReport([], NIGHT), { provenance: LINE })).toContain(`<small>${LINE}</small>`);
    expect(JSON.stringify(renderSlack(report, undefined))).not.toContain("Tirion 0.5");
  });

  it("ends the run log", () => {
    const log = renderRunLog({ night: NIGHT, beats: [], entries: [], redact: (text) => text, provenance: LINE });
    expect(log.trimEnd().split("\n").at(-1)).toBe(`<sub>${LINE}</sub>`);
    expect(renderRunLog({ night: NIGHT, beats: [], entries: [], redact: (text) => text })).not.toContain("<sub>");
  });
});
