import type { Mutant } from "../adapters/types.ts";
import { triageOf, type Triage } from "../agents/triage.ts";
import { describeError } from "./failure.ts";
import { mutantKey } from "./guardrails.ts";
import { resultOf, type StageContext } from "./types.ts";

/** The memory of tried mutants for the survivors of one commit. */
export interface SurvivorMemory {
  /** By `mutantKey`: the survivors that are not tried again, with when they were remembered first. */
  skipped: ReadonlyMap<string, string>;
  /** Records the mutants as tried on this commit. */
  remember(mutants: readonly Mutant[]): Promise<void>;
  /** Drops the records of the mutants, such as those that new tests kill. */
  forget(mutants: readonly Mutant[]): Promise<void>;
}

/**
 * Looks up the survivors in `deps.memory`. Undefined without one. A survivor that the triage says may
 * break something that must never break is always tried again.
 */
export async function recallSurvivors(
  context: StageContext,
  survivors: readonly Mutant[],
  triage: Triage | undefined,
): Promise<SurvivorMemory | undefined> {
  const { memory, git, log } = context.deps;
  if (memory === undefined) return undefined;
  const { base } = resultOf(context, "intake");
  const sources = new Map<string, Promise<string | undefined>>();
  const readSource = (file: string): Promise<string | undefined> => {
    let source = sources.get(file);
    if (source === undefined) {
      source = git.run(["show", `${base}:${file}`]).catch((error: unknown) => {
        log(`fixer: the memory of tried mutants does not know ${file}: ${describeError(error)}`);
        return undefined;
      });
      sources.set(file, source);
    }
    return source;
  };
  const each = async (mutants: readonly Mutant[], work: (mutant: Mutant, source: string) => Promise<void>): Promise<void> => {
    for (const mutant of mutants) {
      const source = await readSource(mutant.file);
      if (source !== undefined) await work(mutant, source);
    }
  };

  const skipped = new Map<string, string>();
  await each(survivors, async (mutant, source) => {
    if ((triageOf(triage, mutant)?.breaks ?? null) !== null) return;
    const found = await memory.find(mutant, source);
    if (found !== undefined) skipped.set(mutantKey(mutant), found.firstSeen);
  });
  return {
    skipped,
    remember: (mutants) => each(mutants, (mutant, source) => memory.remember(mutant, source, context.sha)),
    forget: (mutants) => each(mutants, (mutant, source) => memory.forget(mutant, source)),
  };
}
