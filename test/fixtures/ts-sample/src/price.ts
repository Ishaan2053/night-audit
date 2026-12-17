/** Price after a percentage discount. */
export function discounted(price: number, percent: number): number {
  return price - (price * percent) / 100;
}

/** Orders of 50 or more ship for free. */
export function shipsFree(total: number): boolean {
  return total >= 50;
}
