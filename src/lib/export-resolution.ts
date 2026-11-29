import { getModel, MIDJOURNEY_MODEL_ID, previewRatio } from "./models";
import { isRatio, pixelSize, ratioValue } from "./ratios";

export type UpscaleMode = "standard" | "midjourney-hd" | "qwen";
const UPSCALE_FACTOR = 4;

export function upscaleMode(modelId: string, hd: boolean): UpscaleMode {
  if (modelId === MIDJOURNEY_MODEL_ID && hd) return "midjourney-hd";
  if (modelId === "qwen/qwen-image-2.1-turbo" || modelId === "qwen/qwen-image-3") return "qwen";
  return "standard";
}

export function upscalePlan(mode: UpscaleMode, width: number, height: number, requestedRatio?: string) {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const aspect = requestedRatio && isRatio(requestedRatio) ? ratioValue(requestedRatio) : width / height;
  const reduce = mode === "qwen" && long >= 1900 && long < 2 * short && Math.max(aspect, 1 / aspect) < 2;
  const fraction = mode === "midjourney-hd" ? 0.5 : reduce ? 1600 / long : 1;
  return { width: Math.max(1, Math.round(width * fraction)), height: Math.max(1, Math.round(height * fraction)), scale: UPSCALE_FACTOR };
}

// Midjourney's V8.2 pixel table, plus the 32:9 size observed in Genesis.
const mjStandardPixels = new Map<number, [number, number]>([
  [1, [1024, 1024]], [4 / 3, [1232, 928]], [3 / 2, [1344, 896]], [16 / 9, [1456, 816]], [32 / 9, [2048, 576]],
]);

function typicalSource(modelId: string, generated: string, hd: boolean, version?: string) {
  const ratio = ratioValue(generated);
  const wide = Math.max(ratio, 1 / ratio);
  let area: number;
  let basis = "Typical model output.";
  switch (modelId) {
    case MIDJOURNEY_MODEL_ID: {
      if (version !== "8.2") return null;
      const dims = mjStandardPixels.get(wide);
      if (!dims && (wide > (hd ? 4 : 14))) return null;
      area = (dims ? dims[0] * dims[1] : 1_180_000) * (hd ? 4 : 1);
      if (dims) {
        const [long, short] = dims;
        return { width: (ratio >= 1 ? long : short) * (hd ? 2 : 1), height: (ratio >= 1 ? short : long) * (hd ? 2 : 1), basis };
      }
      break;
    }
    case "qwen/qwen-image-2.1-turbo":
      // The common 3:2 result in local batches is 1536 × 1024.
      area = 1536 * 1024;
      basis = "Based on typical Qwen output. Individual images can vary.";
      break;
    case "qwen/qwen-image-3":
      area = 2048 * 2048;
      basis = "Assumes a 2K source. The provider can return another size.";
      break;
    case "google/gemini-3.1-flash-image":
      area = wide === 1.5 ? 1264 * 848 : 1024 * 1024;
      basis = "Based on typical 1K output.";
      break;
    case "openai/gpt-image-2.5-sunburst":
      area = wide === 1 ? 1024 * 1024 : 1536 * 1024;
      basis = "Based on a typical output size. Individual images can vary.";
      break;
    case "x-ai/grok-imagine-image-2.0":
      area = 1024 * 1024;
      basis = "Assumes a roughly one-megapixel source at the default 1K setting.";
      break;
    default: return null;
  }
  return { width: Math.round(Math.sqrt(area * ratio)), height: Math.round(Math.sqrt(area / ratio)), basis };
}

export function exportSizeHint(modelId: string, ratio: string, enabled: boolean, hd = false, version?: string, legacyLongSide = 0) {
  if (!isRatio(ratio)) return "Choose a valid aspect ratio to see the estimated JPEG size.";
  if (!getModel(modelId)) return "The final JPEG size depends on the generated image.";
  const { generated } = previewRatio(modelId, ratio);
  const source = legacyLongSide > 0
    ? { ...pixelSize(ratio, legacyLongSide), basis: "Based on this batch's saved image size." }
    : typicalSource(modelId, generated, hd, version);
  if (!source) return "The final JPEG size depends on the resolution returned by the generator.";
  const aspect = ratioValue(ratio);
  let { width, height } = source;
  // Mirror the crop tolerance used when saving the generated JPEG.
  if (Math.max(width / height / aspect, aspect / (width / height)) >= 1.015) {
    width = Math.min(width, Math.round(height * aspect));
    height = Math.min(height, Math.round(width / aspect));
  }
  const out = enabled ? upscalePlan(upscaleMode(modelId, hd), width, height, ratio) : { width, height, scale: 1 };
  const mp = out.width * out.height * out.scale ** 2 / 1_000_000;
  const rounded = mp < 1 ? "under 1 MP" : `about ${Math.round(mp)} MP`;
  return `${enabled ? "With AI upscale" : "With upscale off"}, expect ${rounded} per JPEG. ${source.basis}`;
}
