import type { StockModel } from "../models";
import type { SecretFieldId } from "../secret-fields";

/** What the runner asks an image provider to draw. Aspect ratio is never "auto". */
export type GenerateImageRequest = {
  modelId: string;
  prompt: string;
  aspectRatio: string;
  resolution?: string;
  quality?: string;
  signal?: AbortSignal;
  /** Midjourney submit speed. Other providers ignore it. */
  midjourneyMode?: "fast" | "relaxed";
};

export type ImageProvider = {
  id: string;
  label: string;
  secretField?: SecretFieldId;
  models: readonly StockModel[];
  configured: () => boolean;
  generate: (request: GenerateImageRequest) => Promise<Buffer>;
  /** Midjourney returns the four download files from one job. */
  generateSeries?: (request: GenerateImageRequest) => Promise<Buffer[]>;
};
