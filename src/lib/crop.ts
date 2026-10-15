import sharp from "sharp";
import { normalizeRatio, ratioValue } from "./ratios";

export async function fitToRatio(
  input: Buffer,
  ratio: string,
): Promise<{ jpeg: Buffer; cropped: boolean; width: number; height: number }> {
  const requested = normalizeRatio(ratio);
  const target = ratioValue(requested);
  const meta = await sharp(input, { failOn: "none" }).rotate().metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 2 || height < 2) {
    throw new Error("Immagine senza dimensioni");
  }

  const actual = width / height;
  const off = Math.max(actual, target) / Math.min(actual, target);
  if (off < 1.015) {
    const jpeg = await sharp(input, { failOn: "none" })
      .rotate()
      .jpeg({ quality: 92 })
      .toBuffer();
    const sized = await sharp(jpeg).metadata();
    return {
      jpeg,
      cropped: false,
      width: sized.width ?? width,
      height: sized.height ?? height,
    };
  }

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

  const jpeg = await sharp(input, { failOn: "none" })
    .rotate()
    .extract({ left, top, width: safeWidth, height: safeHeight })
    .jpeg({ quality: 92 })
    .toBuffer();
  const sized = await sharp(jpeg).metadata();
  return {
    jpeg,
    cropped: true,
    width: sized.width ?? safeWidth,
    height: sized.height ?? safeHeight,
  };
}
