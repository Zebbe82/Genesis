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
};

export type ImageProvider = {
  id: string;
  label: string;
  secretField: SecretFieldId;
  models: readonly StockModel[];
  configured: () => boolean;
  generate: (request: GenerateImageRequest) => Promise<Buffer>;
};
