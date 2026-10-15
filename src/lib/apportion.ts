/** Largest-remainder split so integer quotas add up to `total`. */
export function apportion(weights: number[], total: number): number[] {
  if (weights.length === 0) return [];
  if (total <= 0) return weights.map(() => 0);

  const safe = weights.map((weight) =>
    Number.isFinite(weight) && weight > 0 ? weight : 0,
  );
  const sum = safe.reduce((left, right) => left + right, 0);

  if (sum <= 0) {
    const base = Math.floor(total / safe.length);
    const even = safe.map(() => base);
    let remainder = total - base * safe.length;
    for (let index = 0; index < even.length && remainder > 0; index += 1) {
      even[index] += 1;
      remainder -= 1;
    }
    return even;
  }

  const exact = safe.map((weight) => (weight / sum) * total);
  const counts = exact.map((value) => Math.floor(value));
  let remainder = total - counts.reduce((left, right) => left + right, 0);
  const order = exact
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);

  for (const item of order) {
    if (remainder <= 0) break;
    counts[item.index] += 1;
    remainder -= 1;
  }

  return counts;
}
