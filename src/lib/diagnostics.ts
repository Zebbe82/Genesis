import fs from "node:fs";
import path from "node:path";
import { absoluteImagePath, getImageRow, listImages, type JobRow } from "./db";
import { engineFileRel } from "./crop";
import { midjourneyBridgeConfigured, midjourneyCachedConnected, midjourneyCachedReady, midjourneyRuntimeInfo, readMidjourneySettings } from "./midjourney";
import { batchLogName, customerLogText } from "./batch-log";

import { version } from "../../package.json";

function localFile(relative: string | null) {
  if (!relative) return { present: false, bytes: 0, readable: false };
  try {
    const absolute = absoluteImagePath(relative);
    const stat = fs.statSync(/* turbopackIgnore: true */ absolute);
    fs.accessSync(/* turbopackIgnore: true */ absolute, fs.constants.R_OK);
    return { present: stat.isFile(), bytes: stat.size, readable: stat.isFile() };
  } catch (error) {
    return { present: false, bytes: 0, readable: false, error: (error as NodeJS.ErrnoException).code || "unavailable" };
  }
}

/** No API keys, cookies, bridge tokens, prompts, image bytes or personal account information. */
export function batchDiagnostics(row: JobRow) {
  return {
    generatedAt: new Date().toISOString(),
    app: { version, platform: process.platform, arch: process.arch, node: process.version },
    midjourney: { bridgeConfigured: midjourneyBridgeConfigured(), cachedConnected: midjourneyCachedConnected(), cachedReady: midjourneyCachedReady(), runtime: midjourneyRuntimeInfo(), settings: row.mj_json ? readMidjourneySettings(row.mj_json) : null },
    batch: { id: row.id, model: row.model_id, status: row.status, stage: row.pipeline_stage, generationActivity: row.generation_activity,
      culling: row.culling_mode, target: row.target_count, kept: row.kept_count, generated: row.attempt_count,
      safetyCap: row.safety_cap, concurrency: row.generation_lanes,
      error: row.error ? customerLogText(row.error) : null, keywordError: row.keyword_error ? customerLogText(row.keyword_error) : null,
      logFilename: batchLogName(row), outputFolderConfigured: Boolean(row.output_folder),
    },
    images: listImages(row.id).map((image) => {
      const stored = getImageRow(image.id);
      const relative = stored?.file_rel || null;
      return { id: image.id, slot: image.slotIndex, verdict: image.verdict, source: image.verdictSource,
        reason: customerLogText(image.reason), file: relative ? path.basename(relative) : null,
        preview: localFile(relative), original: localFile(relative ? engineFileRel(relative) : null),
        keyworded: Boolean(image.title && image.keywords?.length), exportPathTracked: Boolean(image.exportPath), upscale: image.upscaleStatus };
    }),
  };
}
