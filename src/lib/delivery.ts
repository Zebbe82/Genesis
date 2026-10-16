export const DOWNLOAD_NEEDS_KEYWORDS =
  "Il lotto si scarica solo dopo il keywording di tutte le tenute.";

export function keptAreKeyworded(
  images: { verdict: string; title: string | null; keywords: string[] | null }[],
): boolean {
  const kept = images.filter((image) => image.verdict === "keep");
  return (
    kept.length > 0 &&
    kept.every((image) => Boolean(image.title) && (image.keywords?.length ?? 0) > 0)
  );
}
