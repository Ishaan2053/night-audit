import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runReport } from "../../src/cli/report.ts";
import { findGit } from "../../src/git/executable.ts";
import { LEDGER_FILE } from "../../src/ledger/ledger.ts";
import { renderHtml } from "../../src/report/html.ts";
import { SLACK_UNCERTAIN } from "../../src/report/needs.ts";
import { NO_FONT, type SvgToPng } from "../../src/report/png.ts";
import { formatProvenance } from "../../src/report/provenance.ts";
import { rawUrl } from "../../src/report/publish.ts";
import { CONFIG, FAKE_PNG, parked, SOURCE_FILE, World, WORLD_PROVENANCE } from "../pipeline/world.ts";
import { TempFork } from "../replay/fork.ts";

// The real function, unless a test makes it fail.
vi.mock(import("../../src/report/html.ts"), { spy: true });

const NIGHT = "2026-12-18";
const MD = `reports/${NIGHT}.md`;
const HTML = `reports/${NIGHT}.html`;
const PNG = `reports/${NIGHT}.png`;
const WEBHOOK = "https://slack.test/hook/very-secret-path";
const HOUR = 3_600_000;

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
  world.env = { NIGHTAUDIT_SLACK_WEBHOOK: WEBHOOK };
});
afterEach(() => {
  fork.remove();
});

async function run(): Promise<void> {
  expect(await world.run()).toEqual({ code: 0, err: [] });
}

function onMain(path: string): string {
  return fork.clone.run("--git-dir", fork.origin, "show", `main:${path}`);
}

/** The files that the newest report commit on `main` changed. The commit of the run log comes after it. */
function lastCommitted(): string[] {
  const newest = ["--max-count=1", "--grep=^docs: Night Audit report"];
  return fork.clone.run("--git-dir", fork.origin, "log", ...newest, "--name-only", "--format=", "main").split("\n");
}

function reportCommit(): string {
  return fork.clone.run("--git-dir", fork.origin, "log", "--max-count=1", "--grep=^docs: Night Audit report", "--format=%H", "main").trim();
}

function pngOnMain(): Buffer {
  return execFileSync(findGit(), ["--git-dir", fork.origin, "show", `main:${PNG}`], { timeout: 10_000 });
}

function reportCommits(): number {
  return fork.subjects().filter((subject) => subject.startsWith("docs: Night Audit report")).length;
}

function queued(): number {
  return world.ledger.entries().filter(({ type }) => type === "queued").length;
}

/** As if the process was killed after the effect, before the ledger had its result. */
function forget(effect: string): void {
  const file = join(fork.clone.dir, LEDGER_FILE);
  const lines = readFileSync(file, "utf8").split("\n");
  const kept = lines.filter((line) => !(line.includes(`:reporter:${effect}`) && line.includes('"state":"done"')));
  expect(kept).toHaveLength(lines.length - 1);
  writeFileSync(file, kept.join("\n"));
}

describe("the report of a run", () => {
  it("is committed, posted and written once", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    await run();
    expect(onMain(MD)).toContain("| New tests | 1 pull request, 1 merged, killing 1 surviving mutant |");
    expect(lastCommitted()).toEqual([HTML, MD, PNG]);
    expect(onMain(HTML)).toContain("<!doctype html>");
    expect(readFileSync(join(fork.clone.dir, HTML), "utf8").trim()).toBe(onMain(HTML));
    expect(existsSync(join(fork.clone.dir, MD))).toBe(false);
    expect(world.slackPosts).toEqual([
      {
        url: WEBHOOK,
        text: expect.stringContaining("<https://github.com/acme/shop/blob/main/reports/2026-12-18.md|Full report>") as string,
        blocks: expect.arrayContaining([{ type: "header", text: { type: "plain_text", text: `Night Audit, night of ${NIGHT}` } }]) as unknown[],
      },
    ]);
    await run();
    expect([reportCommits(), world.slackPosts.length, queued()]).toEqual([1, 1, 1]);
  });

  it("links to repoUrl and shows the notice", async () => {
    world.notice = "A demo: nothing left this machine.";
    world.repoUrl = "file:///tmp/demo/origin.git/";
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    await run();
    const link = `file:///tmp/demo/origin.git/blob/main/${MD}`;
    expect(world.slackPosts).toEqual([expect.objectContaining({ text: expect.stringContaining(`<${link}|Full report>`) as string })]);
    expect(world.lines).toContainEqual(expect.stringContaining(`report committed: ${link}`));
    expect(onMain(MD).split("\n").slice(0, 3)).toEqual([`# Night Audit, night of ${NIGHT}`, "", "> A demo: nothing left this machine."]);
    expect(onMain(HTML)).toContain(">A demo: nothing left this machine.</p>");
  });

  it("is committed again after more commits in the same night, without a second message", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    fork.pushToOrigin(SOURCE_FILE, "fine\nalso fine\n");
    await run();
    expect(onMain(MD)).toContain("| Commits audited | 2 (");
    expect(onMain(HTML)).toContain("commits audited");
    expect([reportCommits(), world.slackPosts.length, queued()]).toEqual([2, 1, 2]);
  });

  it("says in the next night that nothing was merged", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    await world.clock.sleep(24 * HOUR);
    await run();
    expect(onMain("reports/2026-12-19.md")).toContain("Nothing merged. Nothing to audit.");
    expect(world.slackPosts[1]?.text).toContain("Nothing merged. Nothing to audit.");
  });

  it("is not committed twice after a kill, nor audited", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    forget("report-");
    await run();
    expect([reportCommits(), queued()]).toEqual([1, 1]);
  });

  it("is not audited, but a commit that also changes a source is", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    const names = ["2026-12-10.md", "2026-12-10.html", "2026-12-10.png", "runlog-2026-12-10.md"];
    const files = Object.fromEntries(names.map((name) => [`reports/${name}`, "old\n"]));
    fork.pushFilesToOrigin(files);
    await run();
    expect(queued()).toBe(1);
    fork.pushFilesToOrigin({ [`reports/2026-12-11.md`]: "old\n", [SOURCE_FILE]: "fine\nalso fine\n" });
    await run();
    expect(queued()).toBe(2);
  });

  it("is committed without the HTML page when that cannot be made", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    vi.mocked(renderHtml).mockImplementationOnce(() => {
      throw new Error("no page today");
    });
    expect(await world.run()).toEqual({ code: 1, err: [expect.stringContaining(`HTML report of ${NIGHT}: no page today`)] });
    expect(lastCommitted()).toEqual([MD, PNG]);
    expect(world.slackPosts).toHaveLength(1);
  });

  it("is committed with the HTML page when only the checkout refuses it", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    mkdirSync(join(fork.clone.dir, HTML), { recursive: true });
    expect(await world.run()).toEqual({ code: 1, err: [expect.stringContaining(`HTML report of ${NIGHT}`)] });
    expect(lastCommitted()).toEqual([HTML, MD, PNG]);
  });

  it("is not posted again when a kill leaves open whether it was, and the night stays green", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    expect(onMain(MD)).not.toContain(SLACK_UNCERTAIN);
    forget("slack-");
    await run();
    expect(world.slackPosts).toHaveLength(1);
    expect(world.lines).toContainEqual(expect.stringContaining("Slack: an earlier try was interrupted and may have posted; not sent again"));
    expect(onMain(MD)).toContain(SLACK_UNCERTAIN);
    expect(readFileSync(join(fork.clone.dir, `reports/runlog-${NIGHT}.md`), "utf8")).toContain(`- ${SLACK_UNCERTAIN}`);
    const settled = world.ledger.entries().filter((entry) => entry.type === "effect" && entry.key.endsWith(":slack-1")).at(-1);
    expect(settled).toMatchObject({ state: "done", result: { posted: true, uncertain: true } });
    await run();
    expect([world.slackPosts.length, reportCommits()]).toEqual([1, 2]);
  });

  it("is posted by a later run when Slack refused it", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    world.slack = () => new Response("no_service", { status: 404 });
    const { code, err } = await world.run();
    expect([code, err]).toEqual([1, [expect.stringContaining("HTTP 404 (webhook from NIGHTAUDIT_SLACK_WEBHOOK)")]]);
    world.slack = () => new Response("ok");
    await run();
    await run();
    expect(world.slackPosts).toHaveLength(2);
  });

  it("waits when Slack is busy or cannot be reached", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    const answers = [
      () => new Response("", { status: 429 }),
      () => Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) })),
      () => new Response("ok"),
    ];
    world.slack = () => (answers.shift() ?? (() => new Response("ok")))();
    await run();
    expect(world.slackPosts).toHaveLength(3);
  });

  it("sends the text alone, in the same effect, when Slack refuses the blocks", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    const answers = [() => new Response("invalid_blocks", { status: 400 }), () => new Response("ok")];
    world.slack = () => (answers.shift() ?? (() => new Response("ok")))();
    await run();
    expect(world.slackPosts).toHaveLength(2);
    expect(world.slackPosts[0]?.blocks).toBeDefined();
    expect(Object.keys(world.slackPosts[1] ?? {})).toEqual(["url", "text"]);
    const effects = world.ledger.entries().filter((entry) => entry.type === "effect" && entry.key.includes(":slack-"));
    expect(effects).toMatchObject([
      { key: expect.stringMatching(/:slack-1$/) as string, state: "started" },
      { key: expect.stringMatching(/:slack-1$/) as string, state: "done", result: { posted: true } },
    ]);
  });

  it("sends the text alone after a refusal of the blocks, also when Slack is busy", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    const answers = [() => new Response("", { status: 400 }), () => new Response("", { status: 429 }), () => new Response("ok")];
    world.slack = () => (answers.shift() ?? (() => new Response("ok")))();
    await run();
    expect(world.slackPosts.map(({ blocks }) => blocks !== undefined)).toEqual([true, false, false]);
  });

  it("gives up when Slack refuses the text alone too", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    world.slack = () => new Response("", { status: 400 });
    const { code, err } = await world.run();
    expect([code, err]).toEqual([1, [expect.stringContaining("HTTP 400")]]);
    expect(world.slackPosts.map(({ blocks }) => blocks !== undefined)).toEqual([true, false]);
  });

  it.each([
    ["a server error", () => new Response("", { status: 500 })],
    ["a lost connection", () => Promise.reject(new TypeError(`fetch failed for ${WEBHOOK}`))],
  ])("does not try again after %s, and does not print the webhook", async (_name, answer) => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    world.slack = answer;
    const { code, err } = await world.run();
    expect([code, err]).toEqual([1, [expect.stringContaining("may have been posted")]]);
    // The next run cannot tell this from a kill: it settles the try without sending again.
    await run();
    expect(onMain(MD)).toContain(SLACK_UNCERTAIN);
    expect(world.slackPosts).toHaveLength(1);
    expect(world.slackPosts[0]?.blocks).toBeDefined();
    const ledger = readFileSync(join(fork.clone.dir, LEDGER_FILE), "utf8");
    expect([...world.lines, ...err, ledger].join("\n")).not.toContain("very-secret-path");
  });

  // One key at a time: with both, the run would send traces.
  it.each(["FI_API_KEY", "FI_SECRET_KEY"])("masks the value of %s", async (name) => {
    const value = "made-up-fi-value";
    world.env = { [name]: value };
    world.tirion = () => parked("failed", `refused ${value} today`);
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    await run();
    expect(onMain(MD)).toContain("refused [redacted] today");
    expect(onMain(MD)).not.toContain(value);
  });

  it("refuses a webhook that is not https, and follows the settings", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}report:\n  html: false\n  markdownDir: docs/nights\n`);
    world.env = { NIGHTAUDIT_SLACK_WEBHOOK: "http://slack.test/very-secret-path" };
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    const { err } = await world.run();
    expect(err).toEqual([expect.stringMatching(/not an https URL/)]);
    expect(err.join()).not.toContain("very-secret-path");
    expect(onMain(`docs/nights/${NIGHT}.md`)).toContain("# Night Audit");
    expect(lastCommitted()).toEqual([`docs/nights/${NIGHT}.md`, `docs/nights/${NIGHT}.png`]);
    expect(existsSync(join(fork.clone.dir, `docs/nights/${NIGHT}.html`))).toBe(false);
    expect(existsSync(join(fork.clone.dir, `docs/nights/runlog-${NIGHT}.md`))).toBe(true);
    expect(world.slackPosts).toEqual([]);
  });

  it("goes to report.branch with its run log and a working link when main is protected", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    const before = fork.subjects();
    const hook = '#!/bin/sh\nwhile read -r _ _ ref; do\n  if [ "$ref" = refs/heads/main ]; then echo "GH006: Protected branch update failed" >&2; exit 1; fi\ndone\n';
    writeFileSync(join(fork.origin, "hooks", "pre-receive"), hook, { mode: 0o755 });
    const refused = await world.run();
    expect([refused.code, refused.err]).toEqual([1, [expect.stringContaining("set report.branch in nightaudit.yml")]]);

    fork.clone.write("nightaudit.yml", `${CONFIG}report:\n  branch: audit-reports\n`);
    await world.clock.sleep(24 * HOUR);
    expect(await world.run({ hours: "1" })).toEqual({ code: 0, err: [] });
    const subjects = fork.clone.run("--git-dir", fork.origin, "log", "--reverse", "--format=%s", "audit-reports").split("\n");
    expect(subjects.slice(0, before.length)).toEqual(before);
    const added = subjects.slice(before.length);
    expect(added).toContain(`docs: Night Audit report ${NIGHT}`);
    expect(added.at(-1)).toMatch(/^docs: Night Audit run log /);
    expect(new Set(added).size).toBe(added.length);
    expect(fork.subjects()).toEqual(before);
    const link = `https://github.com/acme/shop/blob/audit-reports/${MD}`;
    expect(world.lines).toContainEqual(expect.stringContaining(`report committed: ${link}`));
    expect(fork.clone.run("--git-dir", fork.origin, "show", `audit-reports:${MD}`)).toContain("# Night Audit");
  });

  it("is committed to a new report.branch in the same night, once", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    world.slack = () => new Response("no_service", { status: 404 });
    expect((await world.run()).code).toBe(1);
    fork.clone.write("nightaudit.yml", `${CONFIG}report:\n  branch: audit-reports\n`);
    world.slack = () => new Response("ok");
    await run();
    await run();
    expect(world.slackPosts.at(-1)?.text).toContain(`/blob/audit-reports/${MD}|Full report>`);
    const reports = ["log", "--format=%s", "main..audit-reports", "--grep=^docs: Night Audit report"];
    expect(fork.clone.run("--git-dir", fork.origin, ...reports)).toBe(`docs: Night Audit report ${NIGHT}`);
    expect(reportCommits()).toBe(1);
  });

  it("still goes to Slack when it cannot be committed", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    // Like a protected branch.
    const hook = join(fork.origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho protected >&2\nexit 1\n", { mode: 0o755 });
    const { code, err } = await world.run();
    expect([code, err]).toEqual([1, [expect.stringContaining("protected")]]);
    expect(world.slackPosts).toMatchObject([{ text: expect.stringContaining("could not be committed") as string }]);
  });
});

describe("report.slackWhen", () => {
  const HELD_BACK = "Slack: nothing needs you, no message (report.slackWhen)";
  const heldBack = (): number => world.lines.filter((line) => line.includes(HELD_BACK)).length;
  const slackEffects = (): number =>
    world.ledger.entries().filter((entry) => entry.type === "effect" && entry.key.includes(":reporter:slack-")).length;
  const slackWhen = (value: string): void => {
    fork.clone.write("nightaudit.yml", `${CONFIG}report:\n  slackWhen: ${value}\n`);
  };
  const pushParked = (): void => {
    world.tirion = () => parked("failed", "gave up");
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
  };

  it.each([
    { value: "always", needs: "nobody", posts: 1 },
    { value: "always", needs: "a person", posts: 1 },
    { value: "needs-you", needs: "nobody", posts: 0 },
    { value: "needs-you", needs: "a person", posts: 1 },
  ])("$value: a night that needs $needs gets $posts message(s), and its report", async ({ value, needs, posts }) => {
    slackWhen(value);
    if (needs === "nobody") fork.pushToOrigin(SOURCE_FILE, "fine\n");
    else pushParked();
    await run();
    expect([world.slackPosts.length, heldBack()]).toEqual([posts, 1 - posts]);
    // Started and done, or nothing at all.
    expect(slackEffects()).toBe(2 * posts);
    expect(onMain(MD).includes("Nothing needs you.")).toBe(needs === "nobody");
    expect(lastCommitted()).toEqual([HTML, MD, PNG]);
    expect(existsSync(join(fork.clone.dir, `reports/runlog-${NIGHT}.md`))).toBe(true);
  });

  it("needs-you: posts a report that could not be committed", async () => {
    slackWhen("needs-you");
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    writeFileSync(join(fork.origin, "hooks", "pre-receive"), "#!/bin/sh\necho protected >&2\nexit 1\n", { mode: 0o755 });
    expect((await world.run()).code).toBe(1);
    expect(world.slackPosts).toMatchObject([{ text: expect.stringContaining("could not be committed") as string }]);
    expect(heldBack()).toBe(0);
  });

  it("needs-you: posts once when a later commit of the same night is parked", async () => {
    slackWhen("needs-you");
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    expect([world.slackPosts.length, heldBack()]).toEqual([0, 1]);
    pushParked();
    await run();
    await run();
    expect([world.slackPosts.length, heldBack(), reportCommits()]).toEqual([1, 1, 2]);
  });
});

describe("the card of a run", () => {
  const CARD_LINE = "![Night Audit card of ";
  const imageBlocks = (post: { blocks?: unknown[] } | undefined): unknown[] =>
    (post?.blocks ?? []).filter((block) => (block as { type: string }).type === "image");

  it("is committed with the report in one commit, also after a kill", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    await run();
    expect(lastCommitted()).toEqual([HTML, MD, PNG]);
    expect(pngOnMain()).toEqual(Buffer.from(FAKE_PNG));
    const [title, card] = onMain(MD).split("\n\n");
    expect(title).toBe(`# Night Audit, night of ${NIGHT}`);
    expect(card).toMatch(new RegExp(String.raw`^!\[Night Audit card of \S+, night of ${NIGHT}: .+\]\(${NIGHT}\.png\)$`));
    expect(existsSync(join(fork.clone.dir, PNG))).toBe(false);
    forget("report-");
    // Other bytes on another machine do not make another commit.
    world.toPng = () => Promise.resolve(Uint8Array.of(1, 2, 3));
    await run();
    expect([reportCommits(), queued()]).toEqual([1, 1]);
    expect(pngOnMain()).toEqual(Buffer.from(FAKE_PNG));
  });

  it.each([
    ["throws", () => Promise.reject(new Error("cannot load the binding")), "no card was made: cannot load the binding"],
    ["finds no font", (_svg: string, log: (line: string) => void) => (log(NO_FONT), Promise.resolve(undefined)), NO_FONT],
  ])("is left out when the converter %s, and the rest is published", async (_name, toPng: SvgToPng, line) => {
    world.toPng = toPng;
    world.visibility = "PUBLIC";
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    expect(lastCommitted()).toEqual([HTML, MD]);
    expect(onMain(MD)).not.toContain(CARD_LINE);
    expect(world.lines).toContainEqual(expect.stringContaining(line));
    expect(world.slackPosts).toHaveLength(1);
    expect(imageBlocks(world.slackPosts[0])).toEqual([]);
    expect(world.repoViews).toBe(0);
  });

  it("is not drawn with report.image: false", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}report:\n  image: false\n`);
    world.toPng = () => Promise.reject(new Error("must not draw"));
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    expect(lastCommitted()).toEqual([HTML, MD]);
    expect(onMain(MD)).not.toContain(CARD_LINE);
    expect(world.lines.join("\n")).not.toContain("no card");
    expect(world.repoViews).toBe(0);
  });

  it("is in the Slack message of a public repository, at the report commit", async () => {
    world.visibility = "PUBLIC";
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    await run();
    const [post] = world.slackPosts;
    const url = `https://raw.githubusercontent.com/acme/shop/${reportCommit()}/reports/${NIGHT}.png`;
    expect(post?.blocks?.[1]).toEqual({ type: "image", image_url: url, alt_text: expect.stringMatching(/\S/) as string });
    expect(post?.blocks?.[0]).toMatchObject({ type: "header" });
    const alt = (post?.blocks?.[1] as { alt_text: string }).alt_text;
    expect(alt.startsWith(CARD_LINE.slice(2))).toBe(true);
    expect(onMain(MD)).toContain(`![${alt}](${NIGHT}.png)`);
  });

  it("takes the commit from the ledger when the report was committed by an earlier run", async () => {
    world.visibility = "PUBLIC";
    world.slack = () => new Response("no_service", { status: 404 });
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    expect((await world.run()).code).toBe(1);
    world.slack = () => new Response("ok");
    await run();
    expect(world.slackPosts).toHaveLength(2);
    const url = `https://raw.githubusercontent.com/acme/shop/${reportCommit()}/reports/${NIGHT}.png`;
    expect(imageBlocks(world.slackPosts[1])).toEqual([expect.objectContaining({ image_url: url })]);
    expect(reportCommits()).toBe(1);
  });

  it.each([
    ["a private repository", "PRIVATE"],
    ["a failing gh", new Error("gh: could not resolve to a Repository")],
  ])("is not in the Slack message of %s", async (_name, visibility) => {
    world.visibility = visibility;
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    expect(world.slackPosts).toHaveLength(1);
    expect(imageBlocks(world.slackPosts[0])).toEqual([]);
    expect(world.repoViews).toBe(1);
    expect(lastCommitted()).toEqual([HTML, MD, PNG]);
  });

  it("has a URL whose parts are encoded", () => {
    expect(rawUrl("acme/shop", "abc123", "./my reports/#1/2026-12-18.png")).toBe(
      "https://raw.githubusercontent.com/acme/shop/abc123/my%20reports/%231/2026-12-18.png",
    );
  });

  it("does not ask GitHub without a webhook", async () => {
    world.env = {};
    world.visibility = "PUBLIC";
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    expect([world.repoViews, world.slackPosts.length]).toEqual([0, 0]);
    expect(lastCommitted()).toEqual([HTML, MD, PNG]);
  });
});

describe("nightaudit report", () => {
  const PNG_BYTES = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
  const drawn: string[] = [];
  const fakePng: SvgToPng = (svg) => {
    drawn.push(svg);
    return Promise.resolve(PNG_BYTES);
  };

  async function report(options: Record<string, string> = {}, toPng: SvgToPng = fakePng) {
    const [out, err]: [string[], string[]] = [[], []];
    const output = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    return { code: await runReport(fork.clone.dir, {}, options, output, world.clock, toPng, () => WORLD_PROVENANCE), out, err };
  }

  async function auditOneNight(): Promise<void> {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    await run();
    await world.clock.sleep(24 * HOUR);
  }

  it("writes the files of the last night with a commit, and publishes nothing", async () => {
    await auditOneNight();
    expect(await report()).toEqual({ code: 0, out: [`wrote ${MD}`, `wrote ${HTML}`, `wrote ${PNG}`], err: [] });
    // Rebuilt with the versions of now, and it says so.
    const made = formatProvenance(WORLD_PROVENANCE);
    expect(readFileSync(join(fork.clone.dir, MD), "utf8").trim()).toBe(onMain(MD).replace(made, `${made} (rebuilt)`));
    expect(onMain(MD).trim().split("\n").at(-1)).toBe(`<sub>${made}</sub>`);
    expect(readFileSync(join(fork.clone.dir, PNG))).toEqual(Buffer.from(PNG_BYTES));
    expect(readFileSync(join(fork.clone.dir, MD), "utf8")).toContain(`](${NIGHT}.png)`);
    expect(drawn.at(-1)).toContain(`Night of ${NIGHT}`);
    const next = ["wrote reports/2026-12-19.md", "wrote reports/2026-12-19.html", "wrote reports/2026-12-19.png"];
    expect((await report({ date: "2026-12-19" })).out).toEqual(next);
    expect([reportCommits(), world.slackPosts.length]).toEqual([1, 1]);
  });

  it.each([
    ["finds no font", (_svg: string, log: (line: string) => void) => (log(NO_FONT), Promise.resolve(undefined)), NO_FONT],
    ["throws", () => Promise.reject(new Error("cannot load the binding")), "no card was made: cannot load the binding"],
  ])("still writes the page and exits with 0 when the converter %s", async (_name, toPng: SvgToPng, line) => {
    await auditOneNight();
    expect(await report({}, toPng)).toEqual({ code: 0, out: [line, `wrote ${MD}`, `wrote ${HTML}`], err: [] });
    expect(existsSync(join(fork.clone.dir, PNG))).toBe(false);
    expect(readFileSync(join(fork.clone.dir, MD), "utf8")).not.toContain("![");
  });

  it("draws no card with report.image: false", async () => {
    await auditOneNight();
    fork.clone.write("nightaudit.yml", `${CONFIG}report:\n  image: false\n`);
    const count = drawn.length;
    expect(await report()).toEqual({ code: 0, out: [`wrote ${MD}`, `wrote ${HTML}`], err: [] });
    expect([existsSync(join(fork.clone.dir, PNG)), drawn.length]).toEqual([false, count]);
  });

  it("refuses a night that the ledger does not cover", async () => {
    expect(await report()).toMatchObject({ code: 1, err: [expect.stringContaining("empty or missing") as string] });
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await run();
    for (const date of ["2026-12-17", "2026-12-19"]) {
      expect(await report({ date })).toMatchObject({ code: 1, err: [expect.stringContaining("covers the nights") as string] });
    }
    expect(await report({ date: "yesterday" })).toMatchObject({ code: 2, err: [expect.stringContaining("--date") as string] });
  });
});
