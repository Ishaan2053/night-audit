import type { NightReport } from "./build.ts";
import { isQuiet, PITCH, QUIET, reportTiles, type Tile } from "./content.ts";
import { headline } from "./headline.ts";

/** The size of the picture, the size that Slack and social sites show for a link. */
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

/** Quoted, because the first name has a space. Fonts that most Linux and macOS machines have. */
export const CARD_FONT = "'DejaVu Sans', Helvetica, Arial, sans-serif";

const HEADLINE_CHARS = 48;
const HEADLINE_LINES = 2;
const LABEL_CHARS = 18;
const LABEL_LINES = 3;

const PAD_X = 64;
const TILE_GAP = 20;
const TILE_TOP = 292;
const TILE_HEIGHT = 210;
const TILE_WIDTH = (CARD_WIDTH - 2 * PAD_X - 3 * TILE_GAP) / 4;

/** No text from the repository goes on the card, but what goes on it is escaped all the same. */
function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Lines of at most `width` characters, split at spaces. A word longer than a line is cut. */
function splitLines(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ").filter((part) => part !== "")) {
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= width) line = `${line} ${word}`;
    else {
      lines.push(line);
      line = word;
    }
    while (line.length > width) {
      lines.push(line.slice(0, width));
      line = line.slice(width);
    }
  }
  return line === "" ? lines : [...lines, line];
}

/** At most `width` characters, cut at the last space if there is one. */
function shorten(line: string, width: number): string {
  if (line.length <= width) return line;
  const space = line.lastIndexOf(" ", width);
  return line.slice(0, space > 0 ? space : width);
}

/** SVG does not break lines. At most `max` lines; what does not fit ends in an ellipsis. */
export function wrapText(text: string, width: number, max: number): string[] {
  const lines = splitLines(text, width);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = `${shorten(kept.at(-1) ?? "", width - 1)}…`;
  return kept;
}

interface TextOptions {
  x: number;
  y: number;
  size: number;
  fill: string;
  weight?: number;
  /** Distance between the baselines of two lines. */
  leading?: number;
}

/** One `<text>`, with a `<tspan>` for each line after the first. */
function text(lines: readonly string[], { x, y, size, fill, weight = 400, leading = size * 1.3 }: TextOptions): string {
  const [first = "", ...rest] = lines.map(escapeXml);
  const spans = rest.map((line) => `<tspan x="${String(x)}" dy="${String(leading)}">${line}</tspan>`).join("");
  return `<text x="${String(x)}" y="${String(y)}" font-size="${String(size)}" font-weight="${String(weight)}" fill="${fill}">${first}${spans}</text>`;
}

function tile({ value, label }: Tile, index: number): string {
  const x = PAD_X + index * (TILE_WIDTH + TILE_GAP);
  const box = `<rect x="${String(x)}" y="${String(TILE_TOP)}" width="${String(TILE_WIDTH)}" height="${String(TILE_HEIGHT)}" rx="16" fill="#161e3d" stroke="#2b3563"/>`;
  const number = text([String(value)], { x: x + 24, y: TILE_TOP + 82, size: 60, fill: "#ffd479", weight: 700 });
  const words = text(wrapText(label, LABEL_CHARS, LABEL_LINES), { x: x + 24, y: TILE_TOP + 124, size: 21, fill: "#c5cce6" });
  return `${box}\n${number}\n${words}`;
}

function middle(report: NightReport): string {
  if (isQuiet(report)) return text([QUIET], { x: PAD_X, y: 360, size: 60, fill: "#e6e9f5", weight: 700 });
  const lines = wrapText(headline(report), HEADLINE_CHARS, HEADLINE_LINES);
  const top = text(lines, { x: PAD_X, y: 212, size: 28, fill: "#e6e9f5", weight: 600 });
  return [top, ...reportTiles(report).map((shown, index) => tile(shown, index))].join("\n");
}

/** The card of the night as an SVG of 1200x630, in the colours of the HTML page. Pure. */
export function renderCardSvg(report: NightReport): string {
  const size = `width="${String(CARD_WIDTH)}" height="${String(CARD_HEIGHT)}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 ${String(CARD_WIDTH)} ${String(CARD_HEIGHT)}" font-family="${CARD_FONT}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#131a35"/><stop offset="0.7" stop-color="#0b1020"/></linearGradient></defs>
<rect ${size} fill="url(#bg)"/>
${text(["Night Audit"], { x: PAD_X, y: 116, size: 56, fill: "#e6e9f5", weight: 700 })}
${text([`Night of ${report.night}`], { x: PAD_X, y: 160, size: 26, fill: "#a9b2d3" })}
${middle(report)}
${text([PITCH], { x: PAD_X, y: CARD_HEIGHT - 56, size: 26, fill: "#a9b2d3" })}
</svg>
`;
}
