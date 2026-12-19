import type { StepRun } from "./steps.ts";

/** A step under this length that ended `done` is quick. */
export const QUICK_MS = 10_000;
/** The most commits named in the row of quick steps. */
const MAX_SHAS = 5;

/** Consecutive quick steps, shown as one row. */
export interface QuickRun {
  kind: "quick";
  count: number;
  startedAt: string;
  endedAt: string;
  tookMs: number;
  /** The short SHAs of the commits involved, in order, each once. */
  shas: string[];
}

export type StepRow = { kind: "step"; step: StepRun } | QuickRun;

function tookMs({ startedAt, endedAt }: StepRun): number | undefined {
  return endedAt === undefined ? undefined : Date.parse(endedAt) - Date.parse(startedAt);
}

function isQuick(step: StepRun): boolean {
  const took = tookMs(step);
  return step.state === "done" && took !== undefined && took < QUICK_MS;
}

function quickRun(steps: readonly StepRun[]): QuickRun {
  const first = steps[0] as StepRun;
  const last = steps.at(-1) as StepRun;
  const shas = [...new Set(steps.flatMap(({ sha }) => (sha === undefined ? [] : [sha])))];
  const total = steps.reduce((sum, step) => sum + (tookMs(step) ?? 0), 0);
  return { kind: "quick", count: steps.length, startedAt: first.startedAt, endedAt: last.endedAt ?? first.startedAt, tookMs: total, shas };
}

/** The rows of the Steps table: two or more consecutive quick steps become one row. */
export function stepRows(steps: readonly StepRun[]): StepRow[] {
  const rows: StepRow[] = [];
  let quick: StepRun[] = [];
  const flush = (): void => {
    if (quick.length === 1) rows.push({ kind: "step", step: quick[0] as StepRun });
    if (quick.length > 1) rows.push(quickRun(quick));
    quick = [];
  };
  for (const step of steps) {
    if (isQuick(step)) {
      quick.push(step);
      continue;
    }
    flush();
    rows.push({ kind: "step", step });
  }
  flush();
  return rows;
}

/** Such as `6 quick steps (abc1234, def5678)`, with at most five commits and then `+K more`. */
export function quickLabel({ count, shas }: QuickRun): string {
  const shown = shas.slice(0, MAX_SHAS);
  const more = shas.length > MAX_SHAS ? [`+${String(shas.length - MAX_SHAS)} more`] : [];
  const names = [...shown, ...more];
  return `${String(count)} quick steps${names.length === 0 ? "" : ` (${names.join(", ")})`}`;
}
