import { describe, expect, it } from "vitest";
import { buildReport, type NightReport, type ReportedPull } from "../../src/report/build.ts";
import {
  CARD_COLOURS,
  CARD_HEIGHT,
  CARD_WIDTH,
  cardAlt,
  cardFacts,
  factRowEnd,
  fitLine,
  NAME_Y,
  pillOf,
  renderCardSvg,
  TITLE_CHARS,
  wrapText,
} from "../../src/report/card.ts";
import { renderHtml } from "../../src/report/html.ts";
import { NO_FONT, svgToPng } from "../../src/report/png.ts";
import { busyNight, NIGHT } from "./night-ledger.ts";

const CONTEXT = { repository: "acme/shop", runMs: 8 * 3_600_000 };
const busy = () => buildReport(busyNight(), NIGHT, [], CONTEXT);
const quiet = () => buildReport([], NIGHT, [], CONTEXT);

/** The numbers of the official run of 2026-12-20. */
function officialRun(): NightReport {
  const base = busy();
  const pull = (number: number): ReportedPull => ({ number, url: `https://github.com/acme/shop/pull/${String(number)}`, sha: "abc1234", source: "mutator", state: "merged", reason: "checks passed" });
  const commits = Array.from({ length: 54 }, (_, index) => ({ sha: String(index).padStart(7, "0"), subject: "s", author: "human" as const, survivors: 0 }));
  return {
    ...base,
    night: "2026-12-20",
    commits,
    queued: 0,
    mutants: { generated: 76, killed: 61, survived: 15, inconclusive: 0, unattributed: 0, killedByNewTests: 14 },
    pulls: [1, 2, 3, 4, 5].map(pull),
    bugs: [],
    parked: [],
    issues: { found: 0, confirmed: 0, waiting: 0, before: { closed: 0, open: 0 } },
  };
}

/** The text of the card, without its tags. */
function words(svg: string): string {
  return svg.replaceAll(/<[^>]+>/g, "");
}

function withNeeds(amount: number): NightReport {
  const report = officialRun();
  return { ...report, parked: Array.from({ length: amount }, (_, index) => ({ sha: String(index), stage: "intake", reason: "r" })) };
}

describe("renderCardSvg", () => {
  it.each([
    ["busy", busy],
    ["quiet", quiet],
  ])("matches the snapshot of a %s night", async (name, report) => {
    await expect(renderCardSvg(report())).toMatchFileSnapshot(`snapshots/${name}.card.svg`);
  });

  it("shows the repository, the share of mutants caught and three facts on the official run", () => {
    const svg = renderCardSvg(officialRun());
    const text = words(svg);
    expect(svg).toContain(`width="${String(CARD_WIDTH)}" height="${String(CARD_HEIGHT)}"`);
    expect(text).toContain("acme/shop");
    expect(text).toContain("Night of 2026-12-20 · ran 8 h 0 min");
    expect(text).toContain("80% → 99%");
    expect(text).toContain("of 76 mutants on the changed lines caught by the tests");
    for (const fact of ["54 commits audited", "5 test PRs merged", "0 new SonarQube issues left"]) expect(text).toContain(fact);
    expect(text).toContain("Nothing needs you");
    for (const gone of ["Your agents ship", "bot", "Nothing needs you.", "parked", "suspected"]) expect(text).not.toContain(gone);
  });

  it.each([
    [0, "Nothing needs you", CARD_COLOURS.green],
    [1, "1 thing needs you", CARD_COLOURS.amber],
    [3, "3 things need you", CARD_COLOURS.amber],
  ])("shows one pill for %i things", (amount, label, fill) => {
    const report = withNeeds(amount);
    expect(pillOf(report)).toEqual({ label, fill });
    const svg = renderCardSvg(report);
    expect(words(svg)).toContain(label);
    expect(svg.match(new RegExp(`fill="${fill}"`, "g"))).toHaveLength(1);
    const other = fill === CARD_COLOURS.green ? CARD_COLOURS.amber : CARD_COLOURS.green;
    expect(svg).not.toContain(other);
  });

  it("counts suspected bugs, pull requests waiting and parked commits", () => {
    const report = busy();
    const waiting = report.pulls.filter(({ state }) => state === "waiting").length;
    const amount = report.bugs.length + waiting + report.parked.length;
    expect(amount).toBeGreaterThan(1);
    expect(pillOf(report).label).toBe(`${String(amount)} things need you`);
  });

  it("shows the commits audited as its number when no mutant was made", () => {
    const report = { ...officialRun(), mutants: { generated: 0, killed: 0, survived: 0, inconclusive: 0, unattributed: 0, killedByNewTests: 0 } };
    const svg = renderCardSvg(report);
    expect(svg).toContain(`fill="${CARD_COLOURS.accent}">54</text>`);
    expect(words(svg)).toContain("commits audited");
    expect(words(svg)).not.toContain("%");
    expect(words(svg).match(/commits audited/g)).toHaveLength(1);
    expect(words(svg)).toContain("5 test PRs merged");
  });

  it("shows only the repository, the night and the quiet line on a quiet night", () => {
    const svg = renderCardSvg(buildReport([], NIGHT, [], { repository: "acme/shop" }));
    expect(words(svg).split("\n").filter((line) => line.trim() !== "")).toEqual(["acme/shop", "Night of 2026-12-18", "Nothing merged. Nothing to audit.", "Night Audit"]);
    expect(svg).not.toContain(CARD_COLOURS.green);
  });

  it.each([
    ["busy", busy],
    ["quiet", quiet],
    ["official", officialRun],
  ])("names Night Audit small and muted at the bottom right, below the facts, on a %s night", (_name, report) => {
    const svg = renderCardSvg(report());
    const name = /<text x="(\d+)" y="(\d+)" text-anchor="end" font-size="(\d+)" font-weight="400" fill="([^"]+)">Night Audit<\/text>/.exec(svg);
    const [x, y, size] = [name?.[1], name?.[2], name?.[3]].map(Number);
    expect(name?.[4]).toBe(CARD_COLOURS.muted);
    expect(CARD_WIDTH - (x ?? 0)).toBeGreaterThanOrEqual(24);
    expect(CARD_HEIGHT - (y ?? 0)).toBeGreaterThanOrEqual(24);
    expect(y).toBe(NAME_Y);
    expect(size).toBeLessThan(24);
    for (const [, factY] of svg.matchAll(/<text x="\d+" y="(\d+)" font-size="24">/g)) expect(NAME_Y - Number(factY) - (size ?? 0)).toBeGreaterThan(0);
    expect(svg).not.toContain("<image");
  });

  it("keeps the row of facts inside the card", () => {
    const many = { ...officialRun(), issues: { found: 120, confirmed: 0, waiting: 0, before: { closed: 0, open: 0 } } };
    for (const report of [officialRun(), busy(), many]) expect(factRowEnd(report)).toBeLessThanOrEqual(CARD_WIDTH - 24);
  });

  it.each([
    [0, "0 new SonarQube issues left"],
    [1, "1 new SonarQube issue left"],
    [2, "2 new SonarQube issues left"],
  ])("counts %i new SonarQube issues found and not fixed", (left, fact) => {
    const report = { ...officialRun(), issues: { found: left + 3, confirmed: 3, waiting: 0, before: { closed: 0, open: 5 } } };
    expect(cardFacts(report).at(-1)).toEqual({ value: left, label: fact.replace(/^\d+ /, "") });
    expect(words(renderCardSvg(report))).toContain(fact);
    expect(words(renderCardSvg(report))).not.toContain("open");
  });

  it("does not count a merged SonarQube fix as a test PR", () => {
    const report = officialRun();
    const [first, ...others] = report.pulls;
    if (first === undefined) throw new Error("no pull request");
    expect(cardFacts({ ...report, pulls: [{ ...first, source: "analyst" }, ...others] })[1]).toEqual({ value: 4, label: "test PRs merged" });
    expect(cardFacts({ ...report, pulls: [{ ...first, source: "analyst" }] })[1]).toEqual({ value: 0, label: "test PRs merged" });
  });

  it("describes the card in its alt text", () => {
    expect(cardAlt(officialRun())).toBe("Night Audit card of acme/shop, night of 2026-12-20: Nothing needs you. 80% → 99% of 76 mutants on the changed lines caught by the tests.");
    expect(cardAlt(withNeeds(1))).toBe("Night Audit card of acme/shop, night of 2026-12-20: 1 thing needs you. 80% → 99% of 76 mutants on the changed lines caught by the tests.");
    const none = { ...withNeeds(2), mutants: { generated: 0, killed: 0, survived: 0, inconclusive: 0, unattributed: 0, killedByNewTests: 0 } };
    expect(cardAlt(none)).toBe("Night Audit card of acme/shop, night of 2026-12-20: 2 things need you.");
    expect(cardAlt(quiet())).toBe("Night Audit card of acme/shop, night of 2026-12-18: Nothing merged. Nothing to audit.");
    expect(cardAlt(buildReport([], NIGHT))).toBe("Night Audit card, night of 2026-12-18: Nothing merged. Nothing to audit.");
    expect(cardAlt({ ...officialRun(), repository: "a[b]/c" })).toContain("card of ab/c,");
  });

  it("shortens a long repository name with an ellipsis, and escapes it", () => {
    const long = `acme/${"very-long-name-".repeat(6)}<&>`;
    const svg = renderCardSvg({ ...officialRun(), repository: long });
    const title = /font-size="44"[^>]*>([^<]*)</.exec(svg)?.[1] ?? "";
    expect(title).toBe(fitLine(long, TITLE_CHARS));
    expect(title).toMatch(/…$/);
    expect(title.length).toBeLessThanOrEqual(TITLE_CHARS);
    expect(renderCardSvg({ ...officialRun(), repository: "a<b>&c/d" })).toContain("a&lt;b&gt;&amp;c/d");
  });

  it("shows the length of the run only when it is known", () => {
    expect(words(renderCardSvg(busy()))).toContain("Night of 2026-12-18 · ran 8 h 0 min");
    const unknown = words(renderCardSvg(buildReport(busyNight(), NIGHT)));
    expect(unknown).toContain("Night of 2026-12-18");
    expect(unknown).not.toContain("ran ");
  });

  it("is the top of the HTML page", () => {
    const report = busy();
    expect(renderHtml(report)).toContain(`<section class="card">\n${renderCardSvg(report)}`);
  });
});

describe("wrapText", () => {
  it("splits at spaces and keeps what fits", () => {
    expect(wrapText("of 12 mutants killed, 3 more by new tests", 18, 3)).toEqual(["of 12 mutants", "killed, 3 more by", "new tests"]);
    expect(wrapText("  short  ", 18, 3)).toEqual(["short"]);
    expect(wrapText("", 18, 3)).toEqual([]);
  });

  it("cuts a word longer than a line", () => {
    expect(wrapText("abcdefghij", 4, 3)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapText("abcdefghijklmn", 4, 2)).toEqual(["abcd", "efg…"]);
  });

  it("ends the last line in an ellipsis within the width", () => {
    expect(wrapText("aaa bbb ccc ddd", 7, 1)).toEqual(["aaa…"]);
    expect(wrapText("aaa bb ccc", 7, 1)).toEqual(["aaa bb…"]);
  });
});

describe("svgToPng", () => {
  it("draws a PNG of 1200x630, or none on a machine without fonts", async () => {
    const log: string[] = [];
    const png = await svgToPng(renderCardSvg(busy()), (line) => log.push(line));
    if (png === undefined) {
      expect(log).toEqual([NO_FONT]);
      return;
    }
    expect(log).toEqual([]);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([1200, 630]);
  }, 30_000);
});
