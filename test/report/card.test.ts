import { describe, expect, it, vi } from "vitest";
import { buildReport } from "../../src/report/build.ts";
import { CARD_HEIGHT, CARD_WIDTH, renderCardSvg, wrapText } from "../../src/report/card.ts";
import { reportTiles } from "../../src/report/content.ts";
import * as headline from "../../src/report/headline.ts";
import { renderHtml } from "../../src/report/html.ts";
import { NO_FONT, svgToPng } from "../../src/report/png.ts";
import { busyNight, NIGHT } from "./night-ledger.ts";

vi.mock(import("../../src/report/headline.ts"), { spy: true });

const busy = () => buildReport(busyNight(), NIGHT, []);
const quiet = () => buildReport([], NIGHT, []);

/** The lines of the first `<text>` that has a font size of 28: the headline. */
function headlineLines(svg: string): string[] {
  const element = /<text [^>]*font-size="28"[^>]*>(.*?)<\/text>/.exec(svg)?.[1] ?? "";
  return element.split(/<tspan[^>]*>/).map((part) => part.replace("</tspan>", ""));
}

describe("renderCardSvg", () => {
  it.each([
    ["busy", busy],
    ["quiet", quiet],
  ])("matches the snapshot of a %s night", async (name, report) => {
    await expect(renderCardSvg(report())).toMatchFileSnapshot(`snapshots/${name}.card.svg`);
  });

  it("shows the same tiles as the page", () => {
    const report = busy();
    const [svg, html] = [renderCardSvg(report), renderHtml(report)];
    for (const { value, label } of reportTiles(report)) {
      expect(html).toContain(`<b>${String(value)}</b><span>${label}</span>`);
      expect(svg).toContain(`>${String(value)}</text>`);
    }
    expect(svg).toContain(`width="${String(CARD_WIDTH)}" height="${String(CARD_HEIGHT)}"`);
  });

  it("puts a long headline on two lines that end in an ellipsis, and escapes it", () => {
    vi.mocked(headline.headline).mockReturnValueOnce(`${"word ".repeat(58)}<a & b>`);
    const lines = headlineLines(renderCardSvg(busy()));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(48);
    expect(lines[1]).toMatch(/…$/);
    vi.mocked(headline.headline).mockReturnValueOnce("Tom & Jerry <script>");
    expect(renderCardSvg(busy())).toContain("Tom &amp; Jerry &lt;script&gt;");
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
