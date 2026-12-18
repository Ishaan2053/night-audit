import { rateAfter, rateBefore, type NightPoint } from "./trends.ts";

const WIDTH = 600;
const HEIGHT = 200;
const PAD = 24;
const LINES = [
  { name: "before", colour: "#a9b2d3", rate: rateBefore },
  { name: "after new tests", colour: "#ffd479", rate: rateAfter },
] as const;

type Spot = { x: number; y: number } | undefined;

function spots(points: readonly NightPoint[], rate: (point: NightPoint) => number | undefined): Spot[] {
  const step = points.length > 1 ? (WIDTH - 2 * PAD) / (points.length - 1) : 0;
  return points.map((point, index) => {
    const value = rate(point);
    if (value === undefined) return undefined;
    return { x: Math.round(PAD + index * step), y: Math.round(HEIGHT - PAD - ((HEIGHT - 2 * PAD) * value) / 100) };
  });
}

/** Runs of known rates. A night without mutants ends a run, so the line has a gap there. */
function runs(line: readonly Spot[]): { x: number; y: number }[][] {
  const result: { x: number; y: number }[][] = [[]];
  for (const spot of line) {
    if (spot === undefined) result.push([]);
    else result.at(-1)?.push(spot);
  }
  return result.filter((run) => run.length > 0);
}

function shape(run: readonly { x: number; y: number }[], colour: string): string {
  if (run.length === 1) {
    const [{ x, y } = { x: 0, y: 0 }] = run;
    return `<circle cx="${String(x)}" cy="${String(y)}" r="3" fill="${colour}"/>`;
  }
  const coordinates = run.map(({ x, y }) => `${String(x)},${String(y)}`).join(" ");
  return `<polyline points="${coordinates}" fill="none" stroke="${colour}" stroke-width="2"/>`;
}

/**
 * The kill rate of each night, before and after new tests, oldest on the left. Plain shapes with colours as
 * attributes, so the page loads nothing. Only numbers and fixed text: nothing from the ledger.
 */
export function trendChart(points: readonly NightPoint[]): string {
  const title = "Kill rate of the changed lines per night, before and after new tests";
  const shapes = LINES.flatMap(({ colour, rate }) => runs(spots(points, rate)).map((run) => shape(run, colour)));
  const legend = LINES.map(
    ({ name, colour }, index) => `<text x="${String(PAD + index * 160)}" y="16" fill="${colour}" font-size="13">${name}</text>`,
  );
  const axis = `<line x1="${String(PAD)}" y1="${String(HEIGHT - PAD)}" x2="${String(WIDTH - PAD)}" y2="${String(HEIGHT - PAD)}" stroke="#2b3563"/>`;
  return [
    `<svg role="img" width="${String(WIDTH)}" height="${String(HEIGHT)}" viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}">`,
    `<title>${title}</title>`,
    axis,
    ...legend,
    ...shapes,
    "</svg>",
  ].join("\n");
}
