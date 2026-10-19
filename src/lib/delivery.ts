export const DOWNLOAD_NEEDS_KEYWORDS =
  "Il lotto si scarica solo dopo il keywording di tutte le tenute.";

export const DOWNLOAD_NEEDS_UPSCALE =
  "Il lotto si scarica solo dopo l'ingrandimento locale. Il JPEG piccolo non è il file per l'agenzia.";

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
