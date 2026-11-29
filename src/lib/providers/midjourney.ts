import { MIDJOURNEY_MODEL } from "../models";
import {
  midjourneyBridgeConfigured,
  midjourneyCachedReady,
  requestMidjourneyImages,
} from "../midjourney";
import { imageCatalog } from "./catalog";
import type { ImageProvider } from "./types";

const entry = imageCatalog.find((item) => item.id === "midjourney");
if (!entry) throw new Error("Midjourney is missing from the image catalog.");

/**
 * The client's own Midjourney session. There is no API key and no proxy.
 * Job calls run in the desktop window that holds the cookies.
 */
export const midjourneyImageProvider: ImageProvider = {
  id: entry.id,
  label: entry.label,
  models: entry.models.length > 0 ? entry.models : [MIDJOURNEY_MODEL],
  configured: () => midjourneyBridgeConfigured() && midjourneyCachedReady(),
  async generate() {
    throw new Error("Midjourney returns four images per job.");
  },
  async generateSeries(request) {
    return requestMidjourneyImages({
      prompt: request.prompt,
      mode: request.midjourneyMode === "relaxed" ? "relaxed" : "fast",
      acceptedJobId: request.midjourneyJobId,
      signal: request.signal,
      onSubmitted: (jobId) => { console.log(`[midjourney] submitted job ${jobId}`); request.onSubmitted?.(jobId); },
      onDiagnostic: request.onDiagnostic,
      onProgress: request.onProgress,
    });
  },
};
