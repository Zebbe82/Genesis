export const PRICE_REFRESH_MS = 10 * 60_000;
export type ImagePriceLine = { provider: string; billable: string; unit: string; costUsd: number; variant: string | null };
export type ModelPrice = {
  id: string; checkedAt: string; stale: boolean; sourceUrl: string;
  inputPerToken?: number | null; outputPerToken?: number | null;
  rawPricing?: Record<string, unknown>;
  imageLines?: ImagePriceLine[];
};
export type PriceCatalog = { models: Record<string, ModelPrice>; fetchedAt: string | null; error: string | null };
export function priceNumber(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim() || !/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
export function priceUsd(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 9, minimumFractionDigits: 0 }).format(value);
}
export function judgePriceText(price?: ModelPrice): string {
  if (price?.inputPerToken == null || price.outputPerToken == null) return "price unavailable";
  return `${priceUsd(price.inputPerToken * 1e6)}/${priceUsd(price.outputPerToken * 1e6)} per M tokens${price.stale ? " · cached" : ""}`;
}
export function outputImagePrices(price?: ModelPrice, resolution?: string): ImagePriceLine[] {
  const output = price?.imageLines?.filter((line) => line.billable === "output_image") ?? [];
  if (!resolution) return output;
  const tier = resolution.toLowerCase();
  // Do not apply a 1K price to a 2K request, or guess unknown variant semantics.
  return output.filter((line) => !line.variant || line.variant.toLowerCase() === tier || line.variant.toLowerCase().split("_").includes(tier));
}
function range(values: number[]) {
  const min = Math.min(...values); const max = Math.max(...values);
  return min === max ? priceUsd(min) : `${priceUsd(min)}–${priceUsd(max)}`;
}
export function imagePriceText(price?: ModelPrice, resolution?: string): string {
  const lines = outputImagePrices(price, resolution);
  if (!lines.length) return "price unavailable";
  const units = [...new Set(lines.map((line) => line.unit))];
  if (units.length !== 1) return `variable billing${price?.stale ? " · cached" : ""}`;
  const unit = units[0];
  const values = lines.map((line) => line.costUsd * (unit === "token" ? 1e6 : 1));
  return `${range(values)}${unit === "token" ? "/M output image tokens" : unit === "image" ? "/image" : `/${unit}`}${price?.stale ? " · cached" : ""}`;
}
export function imagePriceGroup(price?: ModelPrice, resolution?: string): "image" | "token" | "other" {
  const lines = outputImagePrices(price, resolution);
  if (!lines.length) return "other";
  return lines.every((line) => line.unit === "image") ? "image" : lines.every((line) => line.unit === "token") ? "token" : "other";
}
export function compareImagePrices(a: { id: string; resolution?: string }, b: { id: string; resolution?: string }, catalog?: PriceCatalog | null): number {
  const rank = { image: 0, token: 1, other: 2 };
  const ap = catalog?.models[a.id]; const bp = catalog?.models[b.id];
  const ag = imagePriceGroup(ap, a.resolution); const bg = imagePriceGroup(bp, b.resolution);
  if (ag !== bg) return rank[ag] - rank[bg];
  const costs = (price: ModelPrice | undefined, resolution?: string) => Math.min(...outputImagePrices(price, resolution).map((line) => line.costUsd));
  const difference = costs(ap, a.resolution) - costs(bp, b.resolution);
  return Number.isFinite(difference) && difference !== 0 ? difference : a.id.localeCompare(b.id);
}
