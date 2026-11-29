import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "./redact";

type BatchLogTarget = { id: string; created_at: string; output_folder: string | null };
export type BatchLogLevel = "INFO" | "WARN" | "ERROR";

export function batchLogName(job: BatchLogTarget): string {
  return `_log_${job.created_at.replace(/[^0-9T]/g, "").slice(0, 15)}_${job.id.replace(/[^a-z0-9-]/gi, "").slice(0, 8)}.log`;
}

function localLogFolder(job: BatchLogTarget) {
  return path.join(process.env.LOTTO_DATA_DIR || path.join(process.cwd(), "data"), "jobs", job.id);
}

export function customerLogText(message: string): string {
  return redactSecrets(message)
    .replace(/(?:openai\/)?gpt[- ]6(?:\.\d+)?[- ]astra|\bastra\b/gi, "backup quality check")
    .replace(/(?:google\/)?gemini-[\w.-]*carbon|\bcarbon\b/gi, "quality check")
    .replace(/\bBearer\s+[^\s"',}]+/gi, "Bearer [redacted]")
    .replace(/\bsk-or-[a-z0-9-]+/gi, "[redacted]")
    .replace(/data:image\/[^;]+;base64,[a-z0-9+/=]+/gi, "[image omitted]")
    .trimEnd();
}

export function downloadableLog(job: BatchLogTarget): string | null {
  const parts: string[] = [];
  for (const folder of new Set([job.output_folder, localLogFolder(job)])) {
    if (!folder) continue;
    try {
      const file = path.join(folder, batchLogName(job));
      if (fs.lstatSync(file).isFile()) parts.push(customerLogText(fs.readFileSync(file, "utf8")));
    } catch { /* Older and newer batches can have different log locations. */ }
  }
  return parts.length ? parts.join("\n") : null;
}

export function appendBatchLog(job: BatchLogTarget, level: BatchLogLevel, message: string): void {
  const safe = customerLogText(message).replace(/[\r\n]+/g, " ").slice(0, 1200);
  const line = `${new Date().toISOString()} [${level}] ${safe}\n`;
  const folder = localLogFolder(job);
  try {
    fs.mkdirSync(/* turbopackIgnore: true */ folder, { recursive: true });
    fs.appendFileSync(/* turbopackIgnore: true */ path.join(folder, batchLogName(job)), line, "utf8");
  } catch { console.warn("Batch log could not be written", job.id); }
}
