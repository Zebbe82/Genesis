export const PRESET_RATIOS = [
  "3:2",
  "2:3",
  "16:9",
  "9:16",
  "1:1",
  "21:9",
  "5:2",
] as const;

/** Long side the user can choose. The delivered file never goes past 1500. */
export const MIN_LONG_SIDE = 1200;
export const MAX_LONG_SIDE = 1500;
export const DEFAULT_LONG_SIDE = 1200;

export function clampLongSide(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LONG_SIDE;
  return Math.min(MAX_LONG_SIDE, Math.max(MIN_LONG_SIDE, Math.round(value)));
}

/** Zero preserves the generated resolution; positive values retain legacy resizing. */
export function imageLongSide(value: number): number {
  return value === 0 ? 0 : clampLongSide(value);
}

/** Above this stretch, the nearest native ratio is far enough to warn. */
export const FAR_STRETCH = 1.25;

export function isRatio(value: string): boolean {
  const match = /^(\d{1,3}):(\d{1,3})$/.exec(value.trim());
  if (!match) return false;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width >= 1 && height >= 1;
}

export function explicitAspectRatio(value: string): string {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === "auto") {
    throw new Error("The aspect ratio must be the one you chose, not auto.");
  }
  return normalizeRatio(trimmed);
}

export function normalizeRatio(value: string): string {
  const match = /^(\d{1,3}):(\d{1,3})$/.exec(value.trim());
  if (!match) {
    throw new Error("Invalid aspect ratio");
  }
  return `${Number(match[1])}:${Number(match[2])}`;
}

export function ratioValue(ratio: string): number {
  const [width, height] = normalizeRatio(ratio).split(":").map(Number);
  return width / height;
}

export function stretch(left: string, right: string): number {
  const a = ratioValue(left);
  const b = ratioValue(right);
  return Math.max(a, b) / Math.min(a, b);
}

export function nearestRatio(
  requested: string,
  supported: readonly string[],
): string {
  const target = ratioValue(requested);
  let best = supported[0];
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of supported) {
    const distance = Math.abs(Math.log(ratioValue(candidate) / target));
    if (distance < bestDistance - 1e-9) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best;
}

export function ratioChoice(requested: string, supported: readonly string[]) {
  const normalized = normalizeRatio(requested);
  const generated = nearestRatio(normalized, supported);
  const crop = generated !== normalized;
  const far = stretch(normalized, generated) > FAR_STRETCH + 1e-6;
  return { requested: normalized, generated, crop, far };
}

export function pixelSize(ratio: string, longEdge = 1280) {
  const [widthPart, heightPart] = normalizeRatio(ratio).split(":").map(Number);
  const landscape = widthPart >= heightPart;
  let width = landscape
    ? longEdge
    : Math.max(2, Math.round((longEdge * widthPart) / heightPart));
  let height = landscape
    ? Math.max(2, Math.round((longEdge * heightPart) / widthPart))
    : longEdge;
  if (width % 2) width -= 1;
  if (height % 2) height -= 1;
  return { width, height };
}
