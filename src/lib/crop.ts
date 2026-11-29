import sharp from "sharp";
import { clampLongSide, normalizeRatio, pixelSize, ratioValue } from "./ratios";

/** Model pixels as JPEG, with no resize and no crop. */
export async function engineJpeg(input: Buffer): Promise<Buffer> {
  return sharp(input, { failOn: "none" }).rotate().jpeg({ quality: 95 }).toBuffer();
}

export function engineFileRel(fileRel: string): string {
  return fileRel.replace(/\.jpe?g$/i, "-engine.jpg");
}

export async function fitToRatio(
  input: Buffer,
  ratio: string,
  longSide = 1200,
): Promise<{ jpeg: Buffer; cropped: boolean; width: number; height: number }> {
  const requested = normalizeRatio(ratio);
  const target = ratioValue(requested);
  const size = longSide === 0 ? null : pixelSize(requested, clampLongSide(longSide));
  const meta = await sharp(input, { failOn: "none" }).rotate().metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 2 || height < 2) {
    throw new Error("Immagine senza dimensioni");
  }

  const actual = width / height;
  const off = Math.max(actual, target) / Math.min(actual, target);
  const base = sharp(input, { failOn: "none" }).rotate();
  let cropped = false;

  if (off >= 1.015) {
    let cropWidth = width;
    let cropHeight = height;
    if (actual > target) {
      cropWidth = Math.min(width, Math.round(height * target));
    } else {
      cropHeight = Math.min(height, Math.round(width / target));
    }
    if (cropWidth % 2) cropWidth -= 1;
    if (cropHeight % 2) cropHeight -= 1;
    cropWidth = Math.max(2, cropWidth);
    cropHeight = Math.max(2, cropHeight);
    const left = Math.max(0, Math.floor((width - cropWidth) / 2));
    const top = Math.max(0, Math.floor((height - cropHeight) / 2));
    const safeWidth = Math.min(cropWidth, width - left);
    const safeHeight = Math.min(cropHeight, height - top);
    base.extract({ left, top, width: safeWidth, height: safeHeight });
    cropped = true;
  }

  if (size) base.resize(size.width, size.height, { fit: "fill" });
  const jpeg = await base.jpeg({ quality: 92 }).toBuffer();
  const sized = await sharp(jpeg).metadata();
  return {
    jpeg,
    cropped,
    width: sized.width ?? size?.width ?? width,
    height: sized.height ?? size?.height ?? height,
  };
}
