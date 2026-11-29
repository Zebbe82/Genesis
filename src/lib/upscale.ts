import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { writeStockMetadata } from "./metadata";
import { upscalePlan, type UpscaleMode } from "./export-resolution";

export const UPSCALE_MODEL = "4xNomos8kSC";

export const VULKAN_MISSING =
  "vulkan-1.dll is missing. Install the graphics card's Vulkan driver. The small JPEG is not the agency file.";

export const NOT_THE_AGENCY_FILE = "The small JPEG is not the agency file.";

const DLL_NOT_FOUND = 0xc0000135;

export class UpscaleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpscaleError";
  }
}

export function modelFolderName(dir: string): string {
  const trimmed = dir.trim().replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}

export function upscaleArgs(inputPng: string, outputPng: string, modelsDir: string): string[] {
  if (!modelFolderName(modelsDir).includes("models")) {
    throw new UpscaleError(
      `The model folder name must contain "models". ${NOT_THE_AGENCY_FILE}`,
    );
  }
  return ["-i", inputPng, "-o", outputPng, "-z", "4", "-m", modelsDir, "-n", UPSCALE_MODEL];
}

export function windowsVulkanDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const windir = env.SystemRoot || env.WINDIR || "";
  const dirs: string[] = [];
  if (windir) {
    dirs.push(path.join(windir, "System32"));
    dirs.push(windir);
  }
  for (const entry of (env.PATH ?? "").split(path.delimiter)) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed) dirs.push(trimmed);
  }
  return dirs;
}

export function findVulkanDll(dirs: string[], exists: (file: string) => boolean): boolean {
  return dirs.some((dir) => {
    try {
      return exists(path.join(dir, "vulkan-1.dll"));
    } catch {
      return false;
    }
  });
}

export function isVulkanFailure(code: number | null, stderr: string): boolean {
  if (/vcomp140/i.test(stderr)) return false;
  if (/vulkan-1\.dll/i.test(stderr)) return true;
  if (code == null) return false;
  const unsigned = code < 0 ? code + 0x100000000 : code;
  return unsigned === DLL_NOT_FOUND;
}

/** True when the GPU rejected the upscale for memory. Vulkan and the runtime DLL are not this. */
export function isGpuMemoryFailure(message: string): boolean {
  if (/vulkan-1\.dll|vcomp140/i.test(message)) return false;
  return /out of memory|outofmemory|vk_error_out_of_device_memory|failed to allocate|not enough (gpu |video |device )?memory|cuda.*memory|vram/i.test(
    message,
  );
}

export function describeUpscaleExit(code: number | null, stderr: string): string | null {
  if (code === 0) return null;
  if (isVulkanFailure(code, stderr)) return VULKAN_MISSING;
  const detail = stderr.replace(/\s+/g, " ").trim().slice(0, 160);
  return detail
    ? `Local upscale failed: ${detail} ${NOT_THE_AGENCY_FILE}`
    : `Local upscale failed. ${NOT_THE_AGENCY_FILE}`;
}

type UpscalerLayout = {
  root: string;
  exe: string;
  dll: string;
  models: string;
};

export function upscalerLayout(root = process.env.LOTTO_UPSCALER_DIR?.trim() || ""): UpscalerLayout {
  if (!root) {
    throw new UpscaleError(`The upscaler is missing inside Genesis. ${NOT_THE_AGENCY_FILE}`);
  }
  // Electron packages the upscaler separately through extraResources.
  const resolved = path.resolve(/* turbopackIgnore: true */ root);
  return {
    root: resolved,
    exe: path.join(resolved, "upscayl-bin.exe"),
    dll: path.join(resolved, "vcomp140.dll"),
    models: path.join(resolved, "models"),
  };
}

function assertBundled(layout: UpscalerLayout): void {
  const modelBin = path.join(layout.models, `${UPSCALE_MODEL}.bin`);
  const modelParam = path.join(layout.models, `${UPSCALE_MODEL}.param`);
  if (!fs.existsSync(layout.exe) || !fs.existsSync(layout.dll)) {
    throw new UpscaleError(`The upscaler is missing inside Genesis. ${NOT_THE_AGENCY_FILE}`);
  }
  if (!fs.existsSync(modelBin) || !fs.existsSync(modelParam)) {
    throw new UpscaleError(`The ${UPSCALE_MODEL} model is missing inside Genesis. ${NOT_THE_AGENCY_FILE}`);
  }
  if (!modelFolderName(layout.models).includes("models")) {
    throw new UpscaleError(
      `The model folder name must contain "models". ${NOT_THE_AGENCY_FILE}`,
    );
  }
}

function assertVulkan(exeDir: string): void {
  if (process.platform !== "win32") return;
  const found = findVulkanDll([exeDir, ...windowsVulkanDirs()], fs.existsSync);
  if (!found) throw new UpscaleError(VULKAN_MISSING);
}

function runUpscayl(exe: string, args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: path.dirname(exe),
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    const timer = setTimeout(
      () => {
        child.kill();
        reject(new UpscaleError(`Local upscale timed out. ${NOT_THE_AGENCY_FILE}`));
      },
      20 * 60 * 1000,
    );
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (error.code === "ENOENT") {
        reject(new UpscaleError(`The upscaler is missing inside Genesis. ${NOT_THE_AGENCY_FILE}`));
        return;
      }
      reject(new UpscaleError(`Local upscale failed. ${NOT_THE_AGENCY_FILE}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

export async function prepareUpscaleInput(sourceJpeg: string, inputPng: string, mode: UpscaleMode, requestedRatio?: string) {
  const input = sharp(sourceJpeg, { failOn: "none" });
  const { width, height } = await input.metadata();
  if (!width || !height || width < 2 || height < 2) {
    throw new UpscaleError(`Image dimensions are unavailable. ${NOT_THE_AGENCY_FILE}`);
  }
  const plan = upscalePlan(mode, width, height, requestedRatio);
  if (plan.width !== width || plan.height !== height) input.resize(plan.width, plan.height, { fit: "fill" });
  await input.png().toFile(inputPng);
  return plan;
}

export async function upscaleToAgency(
  sourceJpeg: string,
  agencyJpeg: string,
  meta: { title: string; description: string; keywords: string[] },
  mode: UpscaleMode = "standard",
  requestedRatio?: string,
): Promise<void> {
  const layout = upscalerLayout();
  assertBundled(layout);
  assertVulkan(path.dirname(layout.exe));

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-upscale-"));
  const inputPng = path.join(work, "input.png");
  const outputPng = path.join(work, "output.png");
  const tempJpeg = path.join(work, "agency.jpg");
  try {
    const { width, height, scale } = await prepareUpscaleInput(sourceJpeg, inputPng, mode, requestedRatio);
    const args = upscaleArgs(inputPng, outputPng, layout.models);
    const result = await runUpscayl(layout.exe, args);
    const failure = describeUpscaleExit(result.code, result.stderr);
    if (failure) throw new UpscaleError(failure);
    if (!fs.existsSync(outputPng)) {
      throw new UpscaleError(`Local upscale produced no output file. ${NOT_THE_AGENCY_FILE}`);
    }
    const after = await sharp(outputPng, { failOn: "none" }).metadata();
    if (after.width !== width * scale || after.height !== height * scale) {
      throw new UpscaleError(`The upscaler returned an unexpected image size. ${NOT_THE_AGENCY_FILE}`);
    }
    await sharp(outputPng, { failOn: "none" }).jpeg({ quality: 92 }).toFile(tempJpeg);
    await writeStockMetadata(tempJpeg, meta);
    fs.mkdirSync(path.dirname(agencyJpeg), { recursive: true });
    fs.copyFileSync(tempJpeg, agencyJpeg);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
