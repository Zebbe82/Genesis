import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db";

export type LocalSettings = {
  outputFolder: string | null;
  compoundKeywords: boolean;
};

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
    };
    const folder = typeof parsed.outputFolder === "string" ? usableFolder(parsed.outputFolder) : null;
    return {
      outputFolder: folder,
      compoundKeywords: parsed.compoundKeywords === true,
    };
  } catch {
    return { outputFolder: null, compoundKeywords: false };
  }
}

export function updateLocalSettings(patch: {
  outputFolder?: unknown;
  compoundKeywords?: unknown;
}): LocalSettings {
  const current = readLocalSettings();
  let outputFolder = current.outputFolder;
  if (patch.outputFolder !== undefined) {
    if (typeof patch.outputFolder !== "string" || !patch.outputFolder.trim()) {
      throw new Error("Scegli una cartella su questo computer.");
    }
    const resolved = usableFolder(patch.outputFolder);
    if (!resolved) throw new Error("Quella cartella non c'è su questo computer.");
    outputFolder = resolved;
  }
  const compoundKeywords =
    typeof patch.compoundKeywords === "boolean"
      ? patch.compoundKeywords
      : current.compoundKeywords;
  const next: LocalSettings = { outputFolder, compoundKeywords };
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
      .toLowerCase() || "immagine";
  return `${String(input.index + 1).padStart(3, "0")}-${safe}.jpg`;
}

/** Copies the finished agency JPEG into the remembered folder. */
export function publishAgencyJpeg(sourcePath: string, filename: string): string {
  const folder = readLocalSettings().outputFolder;
  if (!folder) {
    throw new Error(
      "Manca la cartella dove salvare i JPEG. Il file piccolo non è il file per l'agenzia.",
    );
  }
  const root = path.resolve(folder);
  let dest = path.resolve(root, filename);
  if (!dest.startsWith(root + path.sep)) {
    throw new Error("Nome file non valido. Il file piccolo non è il file per l'agenzia.");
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
