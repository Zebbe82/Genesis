import type { StockModel } from "../models";
import type { SecretFieldId } from "../secret-fields";
import type { GenerationActivity } from "../types";

/** What the runner asks an image provider to draw. Aspect ratio is never "auto". */
export type GenerateImageRequest = {
  modelId: string;
  prompt: string;
  aspectRatio: string;
  quality?: string;
  signal?: AbortSignal;
  /** Midjourney submit speed. Other providers ignore it. */
  midjourneyMode?: "fast" | "relaxed";
  /** Downloads an accepted job without submitting a new one. */
  midjourneyJobId?: string;
  onSubmitted?: (jobId: string) => void;
  onDiagnostic?: (level: "INFO" | "WARN" | "ERROR", message: string) => void;
  onProgress?: (activity: GenerationActivity) => void;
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
