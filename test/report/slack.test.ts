import { describe, expect, it } from "vitest";
import { buildReport, type NightReport } from "../../src/report/build.ts";
import { renderSlack, SLACK_LIMITS, type MrkdwnText, type SlackBlock, type SlackMessage } from "../../src/report/slack.ts";
import { busyNight, NIGHT } from "./night-ledger.ts";

const LINK = "https://github.com/acme/shop/blob/main/reports/2026-12-18.md";
const IMAGE = "https://raw.githubusercontent.com/acme/shop/0123abc/reports/2026-12-18.png";

function texts(block: SlackBlock): MrkdwnText[] {
  if ("elements" in block) return block.elements;
  if ("fields" in block) return block.fields;
  return block.type === "section" ? [block.text] : [];
}

/** Every limit of Slack that the message must keep. */
function limitProblems({ text, blocks }: SlackMessage): string[] {
  const problems: string[] = [];
  const check = (ok: boolean, problem: string) => {
    if (!ok) problems.push(problem);
  };
  check(text.length >= 1 && text.length <= SLACK_LIMITS.text, `text has ${String(text.length)} characters`);
  check(blocks.length <= SLACK_LIMITS.blocks, `${String(blocks.length)} blocks`);
  for (const block of blocks) {
    if (block.type === "header") {
      check(block.text.text.length <= SLACK_LIMITS.header, "header too long");
    } else if ("fields" in block) {
      check(block.fields.length <= SLACK_LIMITS.fields, "too many fields");
      for (const field of block.fields) check(field.text.length <= SLACK_LIMITS.field, "field too long");
    } else if ("elements" in block) {
      check(block.elements.length <= SLACK_LIMITS.contextElements, "too many context elements");
    } else if (block.type === "image") {
      check(block.alt_text.length >= 1 && block.alt_text.length <= SLACK_LIMITS.altText, "alt text too long");
      check(block.image_url.length <= SLACK_LIMITS.imageUrl, "image URL too long");
    } else {
      const { length } = block.text.text;
      check(length >= 1 && length <= SLACK_LIMITS.section, `section of ${String(length)} characters`);
    }
    for (const part of texts(block)) check(part.verbatim, "mrkdwn without verbatim");
  }
  return problems;
}

function needsText(message: SlackMessage): string {
  const block = message.blocks.find((item) => "text" in item && item.text.text.startsWith("*Needs you*"));
  return block !== undefined && "text" in block ? block.text.text : "";
}

describe("renderSlack", () => {
  it("keeps Slack's limits with 60 bugs and very long names", () => {
    const base = buildReport(busyNight(), NIGHT);
    const long = "n&<".repeat(1700);
    const bugs = Array.from({ length: 60 }, (_, index) => ({
      sha: String(index).padStart(7, "0"),
      file: `test/${long}.test.ts`,
      name: `${String(index)} ${long}`,
      output: long,
      pull: { number: index, url: `https://github.com/acme/shop/pull/${String(index)}` },
    }));
    const report: NightReport = { ...base, night: "x".repeat(200), bugs, parked: [{ sha: "1", stage: long, reason: long }] };
    const message = renderSlack(report, LINK, { url: IMAGE, alt: "a".repeat(5000) });
    expect(limitProblems(message)).toEqual([]);
    const needs = needsText(message).split("\n");
    expect(needs.length).toBeLessThanOrEqual(7);
    expect(needs.at(-1)).toMatch(/^\+\d+ more in the report$/);
    expect(needs[1]).toContain("Suspected bug: ");
    // No entity is cut in half.
    expect(needsText(message)).not.toMatch(/&(?!amp;|lt;|gt;)/);
  });

  it("lists bugs, then pull requests, then parked commits, at most five", () => {
    const report = buildReport(busyNight(), NIGHT);
    const lines = needsText(renderSlack(report, LINK)).split("\n");
    expect(lines.map((line) => line.split(":")[0])).toEqual(["*Needs you*", "• Suspected bug", "• Pull request waiting", "• Parked"]);
    expect(lines[1]).toContain("<https://github.com/acme/shop/pull/3|#3>");
    const many: NightReport = { ...report, parked: Array.from({ length: 8 }, (_, index) => ({ sha: String(index), stage: "intake", reason: "r" })) };
    const more = needsText(renderSlack(many, LINK)).split("\n");
    expect(more).toHaveLength(7);
    expect(more.at(-1)).toBe("+5 more in the report");
  });

  it("escapes mentions and ampersands from outside, in the text and in the blocks", () => {
    const message = renderSlack(buildReport(busyNight("<!channel> <@U1> & `x`\n\ty"), NIGHT), LINK);
    const json = JSON.stringify(message);
    expect(json).not.toMatch(/<!channel>|<@U1>|& /);
    expect(message.text).not.toMatch(/<!channel>|<@U1>/);
    expect(needsText(message)).toContain("&lt;!channel&gt; &lt;@U1&gt; &amp; 'x' y");
  });

  it("has a header, one section and the link on a quiet night", () => {
    const { blocks } = renderSlack(buildReport([], NIGHT), LINK);
    expect(blocks.map(({ type }) => type)).toEqual(["header", "section", "context"]);
    expect(JSON.stringify(blocks.at(-1))).toContain(`<${LINK}|Full report>`);
  });

  it("shows the card right after the header, with the headline as its alt text", () => {
    for (const report of [buildReport(busyNight(), NIGHT), buildReport([], NIGHT)]) {
      const { blocks } = renderSlack(report, LINK, { url: IMAGE, alt: "Nothing needs you." });
      expect(blocks[1]).toEqual({ type: "image", image_url: IMAGE, alt_text: "Nothing needs you." });
      expect(blocks.filter(({ type }) => type === "image")).toHaveLength(1);
    }
    expect(renderSlack(buildReport([], NIGHT), LINK).blocks.map(({ type }) => type)).not.toContain("image");
  });

  it("does not repeat the card in text when the picture is attached", () => {
    const report = buildReport(busyNight(), NIGHT);
    const image = { url: IMAGE, alt: "card" };
    const withPicture = renderSlack(report, LINK, image);
    expect(withPicture.blocks.map(({ type }) => type)).toEqual(["header", "image", "section", "context"]);
    expect(needsText(withPicture)).toMatch(/^\*Needs you\*/);
    expect(JSON.stringify(withPicture.blocks)).not.toContain("commits audited");
    expect(withPicture.blocks.some((block) => "fields" in block)).toBe(false);
    const context = JSON.stringify(withPicture.blocks.at(-1));
    expect(context).toContain("Time used: ");
    expect(context).toContain(`<${LINK}|Full report>`);
    // The text of a notification stays as it is.
    expect(withPicture.text).toBe(renderSlack(report, LINK).text);

    const calm: NightReport = { ...report, bugs: [], parked: [], pulls: [], openIssues: [], hotspots: [], survivors: [], slackUncertain: false, flakyTests: [] };
    expect(renderSlack(calm, LINK, image).blocks.map(({ type }) => type)).toEqual(["header", "image", "context"]);
    expect(renderSlack(buildReport([], NIGHT), LINK, image).blocks.map(({ type }) => type)).toEqual(["header", "image", "context"]);
  });

  it("sends the headline and the numbers without a picture", () => {
    const { blocks } = renderSlack(buildReport(busyNight(), NIGHT), LINK);
    expect(blocks.map(({ type }) => type)).toEqual(["header", "section", "section", "section", "context"]);
    expect(JSON.stringify(blocks[1])).toContain("1 suspected bug and 2 more items need you.");
    expect(blocks.some((block) => "fields" in block)).toBe(true);
  });
});
