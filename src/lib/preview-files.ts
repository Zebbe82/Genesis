import fs from "node:fs";
import path from "node:path";

export function previewFilename(jobId: string, imageId: string): string {
  if (!/^[a-z0-9-]+$/i.test(jobId) || !/^[a-z0-9-]+$/i.test(imageId)) throw new Error("Invalid preview identifier");
  return `genesis-${jobId.slice(0, 8)}-${imageId}.jpg`;
}

export function publishPreview(source: string, folder: string, jobId: string, imageId: string): string {
  const dest = path.join(path.resolve(folder), previewFilename(jobId, imageId));
  fs.copyFileSync(/* turbopackIgnore: true */ source, /* turbopackIgnore: true */ dest, fs.constants.COPYFILE_EXCL);
  return dest;
}

/** Replace only the exact tracked preview owned by this image, never an arbitrary existing JPEG. */
export function replacePreview(source: string, preview: string, folder: string, jobId: string, imageId: string): string {
  const dest = path.join(path.resolve(folder), previewFilename(jobId, imageId));
  if (path.resolve(preview) !== dest) throw new Error("Invalid tracked preview path");
  return replaceTrackedExport(source, dest, folder);
}

/** Only a path already tracked for this image may be replaced by the runner. */
export function replaceTrackedExport(source: string, tracked: string, folder: string): string {
  const dest = path.resolve(tracked);
  if (path.dirname(dest) !== path.resolve(folder) || path.extname(dest).toLowerCase() !== ".jpg") throw new Error("Invalid tracked export path");
  const temporary = `${dest}.${crypto.randomUUID()}.tmp`;
  try {
    fs.copyFileSync(/* turbopackIgnore: true */ source, /* turbopackIgnore: true */ temporary);
    fs.renameSync(/* turbopackIgnore: true */ temporary, /* turbopackIgnore: true */ dest);
  } finally {
    if (fs.existsSync(/* turbopackIgnore: true */ temporary)) fs.unlinkSync(/* turbopackIgnore: true */ temporary);
  }
  return dest;
}
