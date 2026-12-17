import type { Clock } from "../clock.ts";
import { checkBudget, spend, type BudgetItem, type CommitBudget } from "./guardrails.ts";

const MINUTE_MS = 60_000;

/** Keeps track of what one commit uses while a stage runs. */
export class Meter {
  readonly #limits: CommitBudget;
  readonly #clock: Clock;
  #used: CommitBudget;

  constructor(limits: CommitBudget, used: CommitBudget, clock: Clock) {
    this.#limits = limits;
    this.#used = used;
    this.#clock = clock;
  }

  get used(): CommitBudget {
    return this.#used;
  }

  get remaining(): CommitBudget {
    return checkBudget(this.#limits, this.#used).remaining;
  }

  get remainingMs(): number {
    return Math.floor(this.remaining.minutes * MINUTE_MS);
  }

  spend(amount: Partial<CommitBudget>): void {
    this.#used = spend(this.#used, amount);
  }

  /** Which of the items are used up. */
  exhausted(items: readonly BudgetItem[]): BudgetItem[] {
    return checkBudget(this.#limits, this.#used).exhausted.filter((item) => items.includes(item));
  }

  /** Counts the time that `work` takes, also when it fails. */
  async time<T>(work: () => Promise<T>): Promise<T> {
    const start = this.#clock.now().getTime();
    try {
      return await work();
    } finally {
      // The system's clock can be set back.
      this.spend({ minutes: Math.max(0, this.#clock.now().getTime() - start) / MINUTE_MS });
    }
  }
}
