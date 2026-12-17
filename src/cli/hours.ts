export const MAX_HOURS = 168;

/** Reads `--hours`. Throws when it makes no sense. */
export function parseHours(given: string | true | undefined, max = MAX_HOURS): number | undefined {
  if (given === undefined) return undefined;
  const hours = typeof given === "string" && /^\d{1,3}(?:\.\d{1,3})?$/.test(given) ? Number(given) : 0;
  if (hours > 0 && hours <= max) return hours;
  throw new Error(`--hours must be a number above 0, at most ${String(max)}, such as 7 or 0.5; got "${String(given)}"`);
}
