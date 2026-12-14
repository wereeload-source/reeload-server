type Amount = { toString(): string } | number | null | undefined;

/** Adds up the positive amounts, in paise so that rupee fractions do not drift. */
export function totalDue(amounts: Amount[]): number {
  const paise = amounts.reduce<number>(
    (sum, a) => sum + Math.max(0, Math.round(Number(a ?? 0) * 100)),
    0,
  );
  return paise / 100;
}
