import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db";
import { DEFAULT_KEYWORDING_OPTIONS, parseKeywordingOptions, type KeywordingOptions } from "./keywording-options";
import type { CullingMode } from "./types";

export type LocalSettings = {
  outputFolder: string | null;
  compoundKeywords: boolean;
  keywording: KeywordingOptions;
  /** GPU upscale before export. Missing key means on. */
  upscaleEnabled: boolean;
  /** Missing key means the AI judge. */
  cullingMode: CullingMode;
};

export function parseCullingMode(value: unknown, fallback: CullingMode = "auto"): CullingMode {
  return value === "manual" || value === "auto" ? value : fallback;
}

function settingsPath(): string {
  return path.join(dataDir(), "settings.json");
}

function usableFolder(folder: string): string | null {
  try {
    const resolved = path.resolve(folder);
    if (!path.isAbsolute(resolved)) return null;
    if (!fs.statSync(resolved).isDirectory()) return null;
    return resolved;
  } catch {
    return null;
  }
}

export function readLocalSettings(): LocalSettings {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), "utf8")) as {
      outputFolder?: unknown;
      compoundKeywords?: unknown;
      keywording?: unknown;
      upscaleEnabled?: unknown;
      cullingMode?: unknown;
    };
    const folder = typeof parsed.outputFolder === "string" ? usableFolder(parsed.outputFolder) : null;
    const keywording = parseKeywordingOptions(parsed.keywording, {
      ...DEFAULT_KEYWORDING_OPTIONS, compoundKeywords: parsed.compoundKeywords === true,
    });
    return {
      outputFolder: folder,
      compoundKeywords: keywording.compoundKeywords,
      keywording,
      upscaleEnabled: parsed.upscaleEnabled !== false,
      cullingMode: parseCullingMode(parsed.cullingMode),
    };
  } catch {
    return { outputFolder: null, compoundKeywords: false, keywording: { ...DEFAULT_KEYWORDING_OPTIONS }, upscaleEnabled: true, cullingMode: "auto" };
  }
}

export function updateLocalSettings(patch: {
  outputFolder?: unknown;
  compoundKeywords?: unknown;
  keywording?: unknown;
  upscaleEnabled?: unknown;
  cullingMode?: unknown;
}): LocalSettings {
  const current = readLocalSettings();
  let outputFolder = current.outputFolder;
  if (patch.outputFolder !== undefined) {
    if (typeof patch.outputFolder !== "string" || !patch.outputFolder.trim()) {
      throw new Error("Choose a folder on this computer.");
    }
    const resolved = usableFolder(patch.outputFolder);
    if (!resolved) throw new Error("That folder is not on this computer.");
    outputFolder = resolved;
  }
  const keywording = parseKeywordingOptions(patch.keywording, {
    ...current.keywording,
    compoundKeywords: typeof patch.compoundKeywords === "boolean" ? patch.compoundKeywords : current.compoundKeywords,
  });
  const upscaleEnabled =
    typeof patch.upscaleEnabled === "boolean" ? patch.upscaleEnabled : current.upscaleEnabled;
  const cullingMode = parseCullingMode(patch.cullingMode, current.cullingMode);
  const next: LocalSettings = { outputFolder, compoundKeywords: keywording.compoundKeywords, keywording, upscaleEnabled, cullingMode };
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(next));
  return next;
}

export function agencyExportName(input: { index: number; title: string }): string {
  const safe =
    input.title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .toLowerCase() || "image";
  return `${String(input.index + 1).padStart(3, "0")}-${safe}.jpg`;
}

export function deliveryFilename(image: { exportPath?: string | null; previewPath?: string | null; title: string | null }, index: number): string {
  const tracked = image.exportPath || image.previewPath;
  return tracked ? path.basename(tracked) : agencyExportName({ index, title: image.title || "image" });
}

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

type CsvRow = { filename: string; title: string; description: string; keywords: string[] };

export function keywordCsv(rows: CsvRow[]): string {
  const lines = ["Filename,Title,Description,Keywords"];
  for (const row of rows) {
    lines.push(
      [csvCell(row.filename), csvCell(row.title), csvCell(row.description), csvCell(row.keywords.join(", "))].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

export function writeKeywordCsv(folder: string, rows: CsvRow[]): string {
  const dest = path.join(path.resolve(folder), "genesis-keywords.csv");
  const temporary = dest + "." + crypto.randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temporary, keywordCsv(rows), { flag: "wx" });
    fs.renameSync(temporary, dest);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return dest;
}

/** Copies the finished agency JPEG into the remembered folder. */
export function publishAgencyJpeg(sourcePath: string, filename: string, folder = readLocalSettings().outputFolder): string {
  if (!folder) {
    throw new Error(
      "The folder for the JPEGs is missing. The small JPEG is not the agency file.",
    );
  }
  // This is the user's runtime export destination, not a bundled asset directory.
  const root = path.resolve(/* turbopackIgnore: true */ folder);
  const requested = path.resolve(root, filename);
  if (path.dirname(requested) !== root || path.extname(requested).toLowerCase() !== ".jpg") {
    throw new Error("Invalid file name. The small JPEG is not the agency file.");
  }
  const { name, ext } = path.parse(requested);
  let dest = requested;
  for (let suffix = 2; ; suffix += 1) {
    try {
      fs.copyFileSync(sourcePath, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      dest = path.join(root, `${name}-${suffix}${ext}`);
    }
  }
}
