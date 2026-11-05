import sharp from "sharp";

export const SIMILAR_THRESHOLD = 0.84;

export type VisualPrint = {
  hashHi: number;
  hashLo: number;
  hist: number[];
};

/** 16×16 color plus a 9×8 difference hash. Meant to stay under a couple of milliseconds. */
export async function visualPrint(jpeg: Buffer): Promise<VisualPrint> {
  const [color, gray] = await Promise.all([
    sharp(jpeg, { failOn: "none" }).resize(16, 16, { fit: "fill" }).removeAlpha().raw().toBuffer(),
    sharp(jpeg, { failOn: "none" }).resize(9, 8, { fit: "fill" }).grayscale().raw().toBuffer(),
  ]);
  let hashHi = 0;
  let hashLo = 0;
  let bit = 0;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const left = gray[y * 9 + x] ?? 0;
      const right = gray[y * 9 + x + 1] ?? 0;
      const on = left > right ? 1 : 0;
      if (bit < 32) hashHi = (hashHi << 1) | on;
      else hashLo = (hashLo << 1) | on;
      bit += 1;
    }
  }
  const hist = new Array<number>(12).fill(0);
  for (let index = 0; index < color.length; index += 3) {
    hist[Math.min(3, (color[index] ?? 0) >> 6)] += 1;
    hist[4 + Math.min(3, (color[index + 1] ?? 0) >> 6)] += 1;
    hist[8 + Math.min(3, (color[index + 2] ?? 0) >> 6)] += 1;
  }
  return { hashHi, hashLo, hist };
}

function popcount(value: number): number {
  let count = 0;
  let bits = value >>> 0;
  while (bits) {
    count += bits & 1;
    bits >>>= 1;
  }
  return count;
}

export function visualSimilarity(left: VisualPrint, right: VisualPrint): number {
  const distance = popcount(left.hashHi ^ right.hashHi) + popcount(left.hashLo ^ right.hashLo);
  const structure = 1 - distance / 64;
  let overlap = 0;
  let total = 0;
  for (let index = 0; index < left.hist.length; index += 1) {
    overlap += Math.min(left.hist[index] ?? 0, right.hist[index] ?? 0);
    total += left.hist[index] ?? 0;
  }
  const color = total > 0 ? overlap / total : 0;
  return 0.62 * structure + 0.38 * color;
}

export function linkSimilar(ids: readonly string[], related: (left: number, right: number) => boolean): string[][] {
  const links = ids.map(() => [] as string[]);
  for (let left = 0; left < ids.length; left += 1) {
    for (let right = left + 1; right < ids.length; right += 1) {
      if (!related(left, right)) continue;
      const leftId = ids[left];
      const rightId = ids[right];
      if (!leftId || !rightId) continue;
      links[left]?.push(rightId);
      links[right]?.push(leftId);
    }
  }
  return links;
}
