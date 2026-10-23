import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db";
import type { CullingMode } from "./types";

export type LocalSettings = {
  outputFolder: string | null;
  compoundKeywords: boolean;
  /** 4x GPU upscale before export. Missing key means on. */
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
      upscaleEnabled?: unknown;
      cullingMode?: unknown;
    };
    const folder = typeof parsed.outputFolder === "string" ? usableFolder(parsed.outputFolder) : null;
    return {
      outputFolder: folder,
      compoundKeywords: parsed.compoundKeywords === true,
      upscaleEnabled: parsed.upscaleEnabled !== false,
      cullingMode: parseCullingMode(parsed.cullingMode),
    };
  } catch {
    return { outputFolder: null, compoundKeywords: false, upscaleEnabled: true, cullingMode: "auto" };
  }
}

export function updateLocalSettings(patch: {
  outputFolder?: unknown;
  compoundKeywords?: unknown;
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
  const compoundKeywords =
    typeof patch.compoundKeywords === "boolean"
      ? patch.compoundKeywords
      : current.compoundKeywords;
  const upscaleEnabled =
    typeof patch.upscaleEnabled === "boolean" ? patch.upscaleEnabled : current.upscaleEnabled;
  const cullingMode = parseCullingMode(patch.cullingMode, current.cullingMode);
  const next: LocalSettings = { outputFolder, compoundKeywords, upscaleEnabled, cullingMode };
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

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Writes Filename,Title,Description,Keywords beside the exported JPEGs. */
export function writeKeywordCsv(
  folder: string,
  rows: { filename: string; title: string; description: string; keywords: string[] }[],
): string {
  const root = path.resolve(folder);
  const lines = ["Filename,Title,Description,Keywords"];
  for (const row of rows) {
    lines.push(
      [csvCell(row.filename), csvCell(row.title), csvCell(row.description), csvCell(row.keywords.join(", "))].join(","),
    );
  }
  const dest = path.join(root, "genesis-keywords.csv");
  fs.writeFileSync(dest, `${lines.join("\n")}\n`, "utf8");
  return dest;
}

/** Copies the finished agency JPEG into the remembered folder. */
export function publishAgencyJpeg(sourcePath: string, filename: string, folder = readLocalSettings().outputFolder): string {
  if (!folder) {
    throw new Error(
      "The folder for the JPEGs is missing. The small JPEG is not the agency file.",
    );
  }
  const root = path.resolve(folder);
  let dest = path.resolve(root, filename);
  if (!dest.startsWith(root + path.sep)) {
    throw new Error("Invalid file name. The small JPEG is not the agency file.");
  }
  let suffix = 2;
  while (fs.existsSync(dest)) {
    const stamped = filename.replace(/\.jpg$/i, `-${suffix}.jpg`);
    dest = path.resolve(root, stamped);
    suffix += 1;
  }
  fs.copyFileSync(sourcePath, dest);
  return dest;
}
