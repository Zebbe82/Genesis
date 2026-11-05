import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db";

const MAX_BYTES = 32 * 1024;

function memoryPath(): string {
  return path.join(dataDir(), "studio-memory.json");
}

/**
 * The studio form as the user last left it. The desktop page origin can change
 * between launches, so browser storage alone does not survive a restart.
 */
export function readStudioMemory(): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(memoryPath(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function saveStudioMemory(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > MAX_BYTES) return false;
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(memoryPath(), text);
  return true;
}
