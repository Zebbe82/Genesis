import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CLEAR_KEEP_REASON, isParserMiss } from "./cull-reason";
import { isMidjourneyModel, normalizeMidjourneySettings, type MidjourneySettings } from "./midjourney";
import { getModel } from "./models";
import { currentUpscale } from "./upscale-progress";
import type {
  Brief,
  CullDefect,
  JobImage,
  JobStatus,
  JobSummary,
  JobView,
  KeywordStatus,
  PlannedPrompt,
  Style,
  Verdict,
} from "./types";

export type JobRow = {
  id: string;
  order_text: string;
  target_count: number;
  brief_json: string;
  model_id: string;
  auto_keyword: number;
  safety_cap: number;
  status: JobStatus;
  kept_count: number;
  attempt_count: number;
  error: string | null;
  keyword_status: KeywordStatus;
  keyword_error: string | null;
  keyword_credits: number | null;
  simulation: number;
  plan_json: string;
  long_side: number;
  generation_lanes: number;
  mj_json: string | null;
  visual_style: string;
  lighting: string;
  framing: string;
  people: string;
  copy_space: string;
  output_folder: string | null;
  upscale_enabled: number;
  culling_mode: string;
  pipeline_stage: string;
  created_at: string;
  updated_at: string;
};

type ImageRow = {
  id: string;
  job_id: string;
  slot_index: number;
  prompt: string;
  style: Style;
  requested_ratio: string;
  generate_ratio: string;
  cropped: number;
  file_rel: string | null;
  verdict: Verdict;
  verdict_source: "qa" | "override" | "generation" | "pending";
  reason: string;
  cull_json: string | null;
  title: string | null;
  description: string | null;
  keywords_json: string | null;
  agency_rel: string | null;
  upscale_status: string | null;
  export_path: string | null;
  created_at: string;
};

const globalStore = globalThis as unknown as { __lottoDb?: DatabaseSync };

export function dataDir(): string {
  const override = process.env.LOTTO_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(process.cwd(), "data");
}

function openDatabase(): DatabaseSync {
  const directory = dataDir();
  fs.mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(path.join(directory, "lotto.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      order_text TEXT NOT NULL,
      target_count INTEGER NOT NULL,
      brief_json TEXT NOT NULL,
      model_id TEXT NOT NULL,
      auto_keyword INTEGER NOT NULL,
      safety_cap INTEGER NOT NULL,
      status TEXT NOT NULL,
      kept_count INTEGER NOT NULL DEFAULT 0,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      keyword_status TEXT NOT NULL,
      keyword_error TEXT,
      keyword_credits INTEGER,
      simulation INTEGER NOT NULL,
      plan_json TEXT NOT NULL,
      long_side INTEGER NOT NULL DEFAULT 1200,
      generation_lanes INTEGER NOT NULL DEFAULT 2,
      mj_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      slot_index INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      style TEXT NOT NULL,
      requested_ratio TEXT NOT NULL,
      generate_ratio TEXT NOT NULL,
      cropped INTEGER NOT NULL,
      file_rel TEXT,
      verdict TEXT NOT NULL,
      verdict_source TEXT NOT NULL,
      reason TEXT NOT NULL,
      title TEXT,
      description TEXT,
      keywords_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS images_job ON images(job_id, slot_index);
  `);
  const columns = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "long_side")) {
    db.exec("ALTER TABLE jobs ADD COLUMN long_side INTEGER NOT NULL DEFAULT 1200");
  }
  if (!columns.some((column) => column.name === "generation_lanes")) {
    db.exec("ALTER TABLE jobs ADD COLUMN generation_lanes INTEGER NOT NULL DEFAULT 2");
  }
  const creativeColumns: [string, string][] = [
    ["visual_style", "TEXT NOT NULL DEFAULT 'photo'"],
    ["lighting", "TEXT NOT NULL DEFAULT 'auto'"],
    ["framing", "TEXT NOT NULL DEFAULT 'auto'"],
    ["people", "TEXT NOT NULL DEFAULT 'auto'"],
    ["copy_space", "TEXT NOT NULL DEFAULT 'auto'"],
    ["output_folder", "TEXT"],
    ["upscale_enabled", "INTEGER NOT NULL DEFAULT 1"],
    ["culling_mode", "TEXT NOT NULL DEFAULT 'auto'"],
    ["pipeline_stage", "TEXT NOT NULL DEFAULT 'generate'"],
    ["mj_json", "TEXT"],
  ];
  const freshColumns = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[];
  for (const [name, definition] of creativeColumns) {
    if (!freshColumns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${definition}`);
    }
  }
  const imageColumns = db.prepare("PRAGMA table_info(images)").all() as { name: string }[];
  if (!imageColumns.some((column) => column.name === "agency_rel")) {
    db.exec("ALTER TABLE images ADD COLUMN agency_rel TEXT");
  }
  if (!imageColumns.some((column) => column.name === "cull_json")) {
    db.exec("ALTER TABLE images ADD COLUMN cull_json TEXT");
  }
  if (!imageColumns.some((column) => column.name === "upscale_status")) {
    db.exec("ALTER TABLE images ADD COLUMN upscale_status TEXT");
  }
  if (!imageColumns.some((column) => column.name === "export_path")) {
    db.exec("ALTER TABLE images ADD COLUMN export_path TEXT");
  }
  return db;
}

export function getDb(): DatabaseSync {
  if (!globalStore.__lottoDb) globalStore.__lottoDb = openDatabase();
  return globalStore.__lottoDb;
}

function now(): string {
  return new Date().toISOString();
}

function storedGenerationLanes(modelId: string, value: number | undefined): number {
  if (isMidjourneyModel(modelId)) {
    const parsed = Math.round(Number(value));
    if (parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4 || parsed === 5) return parsed;
    return 5;
  }
  if (value === 1 || value === 2 || value === 4 || value === 8 || value === 10) return value;
  return 2;
}

export function createJob(input: {
  id: string;
  orderText: string;
  targetCount: number;
  brief: Brief;
  modelId: string;
  autoKeyword: boolean;
  safetyCap: number;
  simulation: boolean;
  plan: PlannedPrompt[];
  longSide: number;
  generationLanes?: number;
  visualStyle?: string;
  lighting?: string;
  framing?: string;
  people?: string;
  copySpace?: string;
  outputFolder?: string | null;
  upscaleEnabled?: boolean;
  cullingMode?: string;
  midjourney?: MidjourneySettings | null;
}): void {
  const stamp = now();
  getDb()
    .prepare(
      `INSERT INTO jobs (
        id, order_text, target_count, brief_json, model_id, auto_keyword, safety_cap,
        status, kept_count, attempt_count, keyword_status, simulation, plan_json,
        long_side, generation_lanes, mj_json, visual_style, lighting, framing, people, copy_space,
        output_folder, upscale_enabled, culling_mode, pipeline_stage, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', 0, 0, 'off', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'generate', ?, ?)`,
    )
    .run(
      input.id,
      input.orderText,
      input.targetCount,
      JSON.stringify(input.brief),
      input.modelId,
      input.autoKeyword ? 1 : 0,
      input.safetyCap,
      input.simulation ? 1 : 0,
      JSON.stringify(input.plan),
      input.longSide,
      storedGenerationLanes(input.modelId, input.generationLanes),
      isMidjourneyModel(input.modelId) ? JSON.stringify(normalizeMidjourneySettings(input.midjourney ?? {})) : null,
      input.visualStyle || "photo",
      input.lighting || "auto",
      input.framing || "auto",
      input.people || "auto",
      input.copySpace || "auto",
      input.outputFolder ?? null,
      input.upscaleEnabled === false ? 0 : 1,
      input.cullingMode === "manual" ? "manual" : "auto",
      stamp,
      stamp,
    );
}

export function getJobRow(id: string): JobRow | undefined {
  return getDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as
    | JobRow
    | undefined;
}

export function listRunningJobIds(): string[] {
  const rows = getDb()
    .prepare(
      `SELECT id FROM jobs WHERE status = 'running' OR keyword_status = 'running' ORDER BY created_at`,
    )
    .all() as { id: string }[];
  return rows.map((row) => row.id);
}

export function updateJob(
  id: string,
  patch: Partial<{
    status: JobStatus;
    keptCount: number;
    attemptCount: number;
    error: string | null;
    keywordStatus: KeywordStatus;
    keywordError: string | null;
    keywordCredits: number | null;
    pipelineStage: "generate" | "keyword" | "export" | "done";
  }>,
): void {
  const current = getJobRow(id);
  if (!current) return;
  getDb()
    .prepare(
      `UPDATE jobs SET
        status = ?, kept_count = ?, attempt_count = ?, error = ?,
        keyword_status = ?, keyword_error = ?, keyword_credits = ?, pipeline_stage = ?, updated_at = ?
      WHERE id = ?`,
    )
    .run(
      patch.status ?? current.status,
      patch.keptCount ?? current.kept_count,
      patch.attemptCount ?? current.attempt_count,
      patch.error === undefined ? current.error : patch.error,
      patch.keywordStatus ?? current.keyword_status,
      patch.keywordError === undefined ? current.keyword_error : patch.keywordError,
      patch.keywordCredits === undefined
        ? current.keyword_credits
        : patch.keywordCredits,
      patch.pipelineStage ?? current.pipeline_stage ?? "generate",
      now(),
      id,
    );
}

export function readPlan(row: JobRow): PlannedPrompt[] {
  return JSON.parse(row.plan_json) as PlannedPrompt[];
}

export function savePlan(id: string, plan: PlannedPrompt[]): void {
  getDb()
    .prepare("UPDATE jobs SET plan_json = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(plan), now(), id);
}

export function readBrief(row: JobRow): Brief {
  return JSON.parse(row.brief_json) as Brief;
}

export function insertImage(input: {
  id: string;
  jobId: string;
  slotIndex: number;
  prompt: string;
  style: Style;
  requestedRatio: string;
  generateRatio: string;
  cropped: boolean;
  fileRel: string | null;
  verdict: Verdict;
  verdictSource: "qa" | "override" | "generation" | "pending";
  reason: string;
  cullDefects?: CullDefect[];
}): void {
  const db = getDb();
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO images (
        id, job_id, slot_index, prompt, style, requested_ratio, generate_ratio,
        cropped, file_rel, verdict, verdict_source, reason, cull_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id,
      input.jobId,
      input.slotIndex,
      input.prompt,
      input.style,
      input.requestedRatio,
      input.generateRatio,
      input.cropped ? 1 : 0,
      input.fileRel,
      input.verdict,
      input.verdictSource,
      input.reason,
      input.cullDefects && input.cullDefects.length > 0 ? JSON.stringify(input.cullDefects) : null,
      now(),
    );
    const keptDelta = input.verdict === "keep" ? 1 : 0;
    db.prepare(
      `UPDATE jobs SET attempt_count = attempt_count + 1, kept_count = kept_count + ?, updated_at = ? WHERE id = ?`,
    ).run(keptDelta, now(), input.jobId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function readCullDefects(raw: string | null | undefined): CullDefect[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      if (typeof record.id !== "string" || typeof record.title !== "string" || typeof record.reason !== "string") {
        return [];
      }
      return [{ id: record.id, title: record.title, reason: record.reason }];
    });
  } catch {
    return [];
  }
}

function imageFromRow(row: ImageRow): JobImage {
  return {
    id: row.id,
    slotIndex: row.slot_index,
    prompt: row.prompt,
    style: row.style,
    requestedRatio: row.requested_ratio,
    generateRatio: row.generate_ratio,
    cropped: row.cropped === 1,
    verdict: row.verdict,
    verdictSource: row.verdict_source,
    reason: row.reason,
    cullDefects: readCullDefects(row.cull_json),
    title: row.title,
    description: row.description,
    keywords: row.keywords_json
      ? (JSON.parse(row.keywords_json) as string[])
      : null,
    agencyReady: agencyFileReady(row.agency_rel),
    exportPath: row.export_path ?? null,
    upscaleStatus:
      row.upscale_status === "done" || row.upscale_status === "skipped" || row.upscale_status === "failed"
        ? row.upscale_status
        : null,
  };
}

function agencyFileReady(agencyRel: string | null | undefined): boolean {
  if (!agencyRel) return false;
  try {
    return fs.existsSync(absoluteImagePath(agencyRel));
  } catch {
    return false;
  }
}

export function listImages(jobId: string): JobImage[] {
  const rows = getDb()
    .prepare("SELECT * FROM images WHERE job_id = ? ORDER BY slot_index, created_at")
    .all(jobId) as ImageRow[];
  return rows.map(imageFromRow);
}

export function getImageRow(id: string): ImageRow | undefined {
  return getDb().prepare("SELECT * FROM images WHERE id = ?").get(id) as
    | ImageRow
    | undefined;
}

export function absoluteImagePath(fileRel: string): string {
  const root = path.resolve(dataDir());
  const absolute = path.resolve(root, fileRel);
  if (!absolute.startsWith(root + path.sep)) {
    throw new Error("Invalid image path");
  }
  return absolute;
}

/** A stored parser miss is not a defect. Turn it into a keep before anyone reads it. */
export function healParserMisses(jobId: string): number {
  const rows = getDb()
    .prepare("SELECT id, reason FROM images WHERE job_id = ? AND verdict = 'reject'")
    .all(jobId) as { id: string; reason: string | null }[];
  const ids = rows.filter((row) => isParserMiss(row.reason)).map((row) => row.id);
  if (ids.length === 0) return 0;
  const db = getDb();
  db.exec("BEGIN");
  try {
    const update = db.prepare(
      "UPDATE images SET verdict = 'keep', reason = ?, cull_json = NULL WHERE id = ? AND verdict = 'reject'",
    );
    let changed = 0;
    for (const id of ids) {
      const result = update.run(CLEAR_KEEP_REASON, id);
      changed += Number(result.changes);
    }
    if (changed > 0) {
      db.prepare("UPDATE jobs SET kept_count = kept_count + ?, updated_at = ? WHERE id = ?").run(
        changed,
        now(),
        jobId,
      );
    }
    db.exec("COMMIT");
    return changed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function toJobView(row: JobRow): JobView {
  healParserMisses(row.id);
  const fresh = getJobRow(row.id) ?? row;
  const model = getModel(fresh.model_id);
  return {
    id: fresh.id,
    orderText: fresh.order_text,
    targetCount: fresh.target_count,
    brief: readBrief(fresh),
    modelId: fresh.model_id,
    modelName: model?.name ?? fresh.model_id,
    autoKeyword: fresh.auto_keyword === 1,
    safetyCap: fresh.safety_cap,
    status: fresh.status,
    keptCount: fresh.kept_count,
    attemptCount: fresh.attempt_count,
    error: fresh.error,
    keywordStatus: fresh.keyword_status,
    keywordError: fresh.keyword_error,
    keywordCredits: fresh.keyword_credits,
    simulation: fresh.simulation === 1,
    longSide: fresh.long_side,
    visualStyle: fresh.visual_style || "photo",
    lighting: fresh.lighting || "auto",
    framing: fresh.framing || "auto",
    people: fresh.people || "auto",
    copySpace: fresh.copy_space || "auto",
    outputFolder: fresh.output_folder ?? null,
    upscaleEnabled: fresh.upscale_enabled !== 0,
    cullingMode: fresh.culling_mode === "manual" ? "manual" : "auto",
    pipelineStage:
      fresh.pipeline_stage === "keyword" || fresh.pipeline_stage === "export" || fresh.pipeline_stage === "done"
        ? fresh.pipeline_stage
        : "generate",
    createdAt: fresh.created_at,
    updatedAt: fresh.updated_at,
    images: listImages(fresh.id),
    upscale: currentUpscale(fresh.id),
  };
}

export function listJobSummaries(limit = 12): JobSummary[] {
  const rows = getDb()
    .prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?")
    .all(limit) as JobRow[];
  return rows.map((row) => {
    healParserMisses(row.id);
    const fresh = getJobRow(row.id) ?? row;
    const model = getModel(fresh.model_id);
    return {
      id: fresh.id,
      orderText: fresh.order_text,
      targetCount: fresh.target_count,
      modelName: model?.name ?? fresh.model_id,
      status: fresh.status,
      keptCount: fresh.kept_count,
      attemptCount: row.attempt_count,
      safetyCap: row.safety_cap,
      simulation: row.simulation === 1,
      keywordStatus: row.keyword_status,
      createdAt: row.created_at,
      previewImageId: previewImageId(fresh.id),
      outputFolder: fresh.output_folder ?? null,
    };
  });
}

function previewImageId(jobId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT id FROM images
       WHERE job_id = ? AND verdict = 'keep' AND file_rel IS NOT NULL
       ORDER BY slot_index LIMIT 1`,
    )
    .get(jobId) as { id: string } | undefined;
  return row?.id ?? null;
}

export function setJobUpscaleEnabled(id: string, enabled: boolean): void {
  getDb()
    .prepare("UPDATE jobs SET upscale_enabled = ?, updated_at = ? WHERE id = ?")
    .run(enabled ? 1 : 0, now(), id);
}

export function setImageVerdict(
  imageId: string,
  verdict: "keep" | "reject",
): JobView | null {
  const row = getImageRow(imageId);
  if (!row || !row.file_rel) return null;
  if (row.verdict !== "keep" && row.verdict !== "reject") return null;
  if (row.verdict === verdict) {
    const job = getJobRow(row.job_id);
    return job ? toJobView(job) : null;
  }

  const change = (verdict === "keep" ? 1 : 0) - (row.verdict === "keep" ? 1 : 0);
  const reason = verdict === "keep" ? "Kept manually." : "Rejected manually.";
  const db = getDb();
  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE images SET verdict = ?, verdict_source = 'override', reason = ?, cull_json = NULL WHERE id = ?`,
    ).run(verdict, reason, imageId);
    db.prepare(
      `UPDATE jobs SET kept_count = MAX(0, kept_count + ?), updated_at = ? WHERE id = ?`,
    ).run(change, now(), row.job_id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  const job = getJobRow(row.job_id);
  return job ? toJobView(job) : null;
}

export function saveImageKeywords(
  imageId: string,
  meta: { title: string; description: string; keywords: string[] },
): void {
  getDb()
    .prepare(
      `UPDATE images SET title = ?, description = ?, keywords_json = ? WHERE id = ?`,
    )
    .run(meta.title, meta.description, JSON.stringify(meta.keywords), imageId);
}

export function saveImageAgency(imageId: string, agencyRel: string): void {
  getDb().prepare("UPDATE images SET agency_rel = ? WHERE id = ?").run(agencyRel, imageId);
}

export function saveImageUpscaleStatus(imageId: string, status: "done" | "skipped" | "failed"): void {
  getDb().prepare("UPDATE images SET upscale_status = ? WHERE id = ?").run(status, imageId);
}

/** Turns a pending card into keep, reject, or error. Kept count moves only on keep. */
export function settlePendingVerdict(
  imageId: string,
  input: {
    verdict: "keep" | "reject" | "error";
    reason: string;
    cullDefects?: CullDefect[];
    verdictSource?: "qa" | "generation";
  },
): boolean {
  const row = getImageRow(imageId);
  if (!row || row.verdict !== "pending") return false;
  const db = getDb();
  db.exec("BEGIN");
  try {
    const result = db.prepare(
      `UPDATE images SET verdict = ?, verdict_source = ?, reason = ?, cull_json = ? WHERE id = ? AND verdict = 'pending'`,
    ).run(
      input.verdict,
      input.verdictSource ?? (input.verdict === "error" ? "generation" : "qa"),
      input.reason,
      input.cullDefects && input.cullDefects.length > 0 ? JSON.stringify(input.cullDefects) : null,
      imageId,
    );
    const changed = Number(result.changes) > 0;
    if (changed && input.verdict === "keep") {
      db.prepare("UPDATE jobs SET kept_count = kept_count + 1, updated_at = ? WHERE id = ?").run(now(), row.job_id);
    }
    db.exec("COMMIT");
    return changed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Stop marks unfinished QA as rejected. Kept count stays where it is. */
export function rejectPendingImages(jobId: string, reason: string): number {
  const result = getDb()
    .prepare(
      `UPDATE images SET verdict = 'reject', verdict_source = 'qa', reason = ?, cull_json = NULL
       WHERE job_id = ? AND verdict = 'pending'`,
    )
    .run(reason, jobId);
  return Number(result.changes);
}

export function saveImageExportPath(imageId: string, exportPath: string): void {
  getDb().prepare("UPDATE images SET export_path = ? WHERE id = ?").run(exportPath, imageId);
}

export function clearImageExportPath(imageId: string): void {
  getDb().prepare("UPDATE images SET export_path = NULL WHERE id = ?").run(imageId);
}
