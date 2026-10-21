export const DOWNLOAD_NEEDS_KEYWORDS =
  "The batch can be downloaded only after every kept image is keyworded.";

export const DOWNLOAD_NEEDS_UPSCALE =
  "The batch can be downloaded only after the local upscale. The small JPEG is not the agency file.";

export function keptAreKeyworded(
  images: { verdict: string; title: string | null; keywords: string[] | null }[],
): boolean {
  const kept = images.filter((image) => image.verdict === "keep");
  return (
    kept.length > 0 &&
    kept.every((image) => Boolean(image.title) && (image.keywords?.length ?? 0) > 0)
  );
}

export function keptAreUpscaled(
  images: { verdict: string; agencyReady: boolean }[],
): boolean {
  const kept = images.filter((image) => image.verdict === "keep");
  return kept.length > 0 && kept.every((image) => image.agencyReady);
}

/** The archive entry is the upscaled JPEG. The preview file is never a substitute. */
export function agencyZipPath(agencyRel: string | null | undefined): string {
  if (!agencyRel) throw new Error(DOWNLOAD_NEEDS_UPSCALE);
  return agencyRel;
}
