import fs from "node:fs";
import path from "node:path";
import { parseBackground } from "./background";
import { DatabaseSync } from "node:sqlite";
import { QA_ERROR_REASON, isUnjudgedReason } from "./cull-reason";
import { appendBatchLog } from "./batch-log";
import { parseKeywordingOptions, type KeywordingOptions } from "./keywording-options";
import { isMidjourneyModel, midjourneySignInRequired, MJ_VERIFICATION_REQUIRED, normalizeMidjourneySettings, readMidjourneySettings, type MidjourneySettings } from "./midjourney";
import { getCullJudge, resolveCullJudgeId, getModel, MIDJOURNEY_MODEL_ID } from "./models";
import { currentUpscale } from "./upscale-progress";
import { OPENROUTER_CREDIT_MESSAGE, STOPPED_QA_REASON } from "./user-messages";
import type { ReviewResult } from "./qa";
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
  keyword_wait_connection: string | null;
  keyword_credits: number | null;
  keywording_json: string | null;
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
  background: string;
  output_folder: string | null;
  upscale_enabled: number;
  culling_mode: string;
  cull_saved_only: number;
  cull_return_status?: string;
  judge_model: string | null;
  lab_sample: number;
  pipeline_stage: string;
  generation_activity: string | null;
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
  mj_review_json: string | null;
  verdict: Verdict;
  verdict_source: "qa" | "override" | "generation" | "pending";
  reason: string;
  cull_json: string | null;
  title: string | null;
  description: string | null;
  keywords_json: string | null;
  pending_keyword_json: string | null;
  agency_rel: string | null;
  upscale_status: string | null;
  export_path: string | null;
  preview_path: string | null;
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
    CREATE TABLE IF NOT EXISTS mj_pending_jobs (
      job_id TEXT NOT NULL, slot_index INTEGER NOT NULL, remote_id TEXT NOT NULL,
      PRIMARY KEY (job_id, slot_index)
    );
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
    ["background", "TEXT NOT NULL DEFAULT 'scene'"],
    ["output_folder", "TEXT"],
    ["upscale_enabled", "INTEGER NOT NULL DEFAULT 1"],
    ["culling_mode", "TEXT NOT NULL DEFAULT 'auto'"],
    ["keywording_json", "TEXT"],
    ["keyword_wait_connection", "TEXT"],
    ["cull_return_status", "TEXT"],
    ["cull_saved_only", "INTEGER NOT NULL DEFAULT 0"],
    ["judge_model", "TEXT"],
    ["lab_sample", "INTEGER NOT NULL DEFAULT 0"],
    ["pipeline_stage", "TEXT NOT NULL DEFAULT 'generate'"],
    ["generation_activity", "TEXT"],
    ["mj_json", "TEXT"],
  ];
  const freshColumns = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[];
  for (const [name, definition] of creativeColumns) {
    if (!freshColumns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${definition}`);
    }
  }
  const imageColumns = db.prepare("PRAGMA table_info(images)").all() as { name: string }[];
  if (!imageColumns.some((column) => column.name === "pending_keyword_json")) {
    db.exec("ALTER TABLE images ADD COLUMN pending_keyword_json TEXT");
  }
  if (!imageColumns.some((column) => column.name === "mj_review_json")) {
    db.exec("ALTER TABLE images ADD COLUMN mj_review_json TEXT");
  }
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
  if (!imageColumns.some((column) => column.name === "preview_path")) {
    db.exec("ALTER TABLE images ADD COLUMN preview_path TEXT");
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
  background?: string;
  outputFolder?: string | null;
  upscaleEnabled?: boolean;
  cullingMode?: string;
  keywording?: KeywordingOptions;
  judgeModel?: string;
  labSample?: boolean;
  midjourney?: MidjourneySettings | null;
}): void {
  const stamp = now();
  getDb()
    .prepare(
      `INSERT INTO jobs (
        id, order_text, target_count, brief_json, model_id, auto_keyword, safety_cap,
        status, kept_count, attempt_count, keyword_status, simulation, plan_json,
        long_side, generation_lanes, mj_json, visual_style, lighting, framing, people, copy_space, background,
        output_folder, upscale_enabled, culling_mode, judge_model, keywording_json, lab_sample, pipeline_stage, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', 0, 0, 'off', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'generate', ?, ?)`,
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
      parseBackground(input.background, "scene"),
      input.outputFolder ?? null,
      input.upscaleEnabled === false ? 0 : 1,
      input.cullingMode === "manual" ? "manual" : "auto",
      resolveCullJudgeId(input.judgeModel),
      input.keywording ? JSON.stringify(input.keywording) : null,
      input.labSample ? 1 : 0,
      stamp,
      stamp,
    );
  const row = getJobRow(input.id);
  const judge = getCullJudge(row?.judge_model);
  if (row) appendBatchLog(row, input.cullingMode === "manual" ? "WARN" : "INFO",
    `Batch started: model=${row.model_id}; culling=${row.culling_mode}; target=${row.target_count}; safetyCap=${row.safety_cap}; parallelLimit=${row.generation_lanes}; upscale=${row.upscale_enabled !== 0}; ${row.culling_mode === "manual" ? "AI judge DISABLED; generated images are not judged." : `AI judge enabled (${judge?.label}; model=${row.judge_model}).`}`);
}

export function getJobRow(id: string): JobRow | undefined {
  return getDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as
    | JobRow
    | undefined;
}

export function setGenerationActivity(id: string, activity: NonNullable<JobView["generationActivity"]>): void {
  getDb().prepare("UPDATE jobs SET generation_activity = ?, updated_at = ? WHERE id = ?").run(activity, now(), id);
}

export function listRunningJobIds(): string[] {
  const rows = getDb()
    .prepare(
      `SELECT id FROM jobs WHERE status = 'running' OR keyword_status = 'running'
       OR pipeline_stage IN ('keyword', 'export') ORDER BY created_at`,
    )
    .all() as { id: string }[];
  return rows.map((row) => row.id);
}

export function keywordJobsToReconnect(connectionId: string): string[] {
  const rows = getDb().prepare(`SELECT id FROM jobs WHERE keyword_status = 'awaiting_connection'
    AND keyword_wait_connection IS NOT ? AND lab_sample = 0 ORDER BY created_at`).all(connectionId) as { id: string }[];
  return rows.map((row) => row.id);
}

export function exportedKeywordsInFolder(folder: string) {
  const root = path.resolve(folder);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  const rows = getDb().prepare(`SELECT export_path, title, description, keywords_json FROM images
    WHERE verdict = 'keep' AND title <> '' AND keywords_json IS NOT NULL
      AND substr(export_path, 1, length(?)) = ? COLLATE NOCASE
    ORDER BY job_id, slot_index, created_at`).all(prefix, prefix) as {
    export_path: string; title: string; description: string | null; keywords_json: string;
  }[];
  return rows.flatMap(row => {
    if (path.relative(root, path.dirname(row.export_path)) || !fs.existsSync(row.export_path)) return [];
    const keywords = JSON.parse(row.keywords_json) as string[];
    return keywords.length ? [{ filename: path.basename(row.export_path), title: row.title,
      description: row.description ?? row.title, keywords }] : [];
  });
}

/** Older versions recorded auth failures as ordinary delivery errors. Only adopt those after sign-in. */
export function recognizeLegacyKeywordPauses(): void {
  getDb().prepare(`UPDATE jobs SET keyword_status = 'awaiting_connection', keyword_wait_connection = NULL
    WHERE lab_sample = 0 AND keyword_status IN ('partial','failed','missing_token')
    AND keyword_error IN ('The PhotoKeyworder API key is missing.',
      'Your PhotoKeyworder connection was revoked. Connect your account again.',
      'PhotoKeyworder API key is not valid. Check the key at photokeyworder.ai.')
    AND EXISTS (SELECT 1 FROM images WHERE job_id = jobs.id AND verdict = 'keep'
      AND file_rel IS NOT NULL AND (title IS NULL OR title = '' OR keywords_json IS NULL OR keywords_json = '[]'))`).run();
}

export function midjourneyGenerationActive(): boolean {
  return Boolean(getDb().prepare(`SELECT 1 FROM jobs WHERE model_id = ? AND status = 'running'
    AND pipeline_stage = 'generate' AND cull_saved_only = 0 AND simulation = 0 LIMIT 1`).get(MIDJOURNEY_MODEL_ID));
}

export function isCreditPaused(row: JobRow): boolean {
  return !row.lab_sample && !row.simulation && (row.status === "paused" || row.status === "failed") && row.error === OPENROUTER_CREDIT_MESSAGE;
}

/** Requeue only local images that lost their verdict when the credit ran out. */
export function canResumeStopped(row: JobRow): boolean {
  return !row.lab_sample && !row.simulation && (row.status === "stopped" ||
    (row.status === "failed" && row.pipeline_stage === "generate" &&
      (isUnjudgedReason(row.error) || (isMidjourneyModel(row.model_id) &&
        (midjourneySignInRequired(row.error) || row.error === MJ_VERIFICATION_REQUIRED)))));
}

export function canJudgeSaved(row: JobRow): boolean {
  return !row.lab_sample && !row.simulation && ["stopped", "failed", "done"].includes(row.status) && !isCreditPaused(row);
}

const savedCullingCandidates = `job_id = ? AND file_rel IS NOT NULL AND export_path IS NULL AND (
  verdict = 'pending'
  OR (verdict_source = 'qa' AND verdict = 'error')
  OR (verdict = 'keep' AND (verdict_source = 'generation' OR reason = 'Manual review') AND verdict_source <> 'override')
)`;

function candidatesFor(row: JobRow): string {
  return row.status === "stopped" ? savedCullingCandidates : savedCullingCandidates + " AND verdict='error' AND verdict_source='qa'";
}

export function hasSavedCullingCandidates(id: string): boolean {
  const row = getJobRow(id);
  return Boolean(row && getDb().prepare(`SELECT 1 FROM images WHERE ${candidatesFor(row)} LIMIT 1`).get(id));
}

/** Resume a stopped run or queue a separate culling pass over local images. */
export function restartBatch(id: string, judgeSaved: boolean): boolean {
  const row = getJobRow(id);
  if (!row || (judgeSaved ? !canJudgeSaved(row) : !canResumeStopped(row) && !isCreditPaused(row))) return false;
  const creditPaused = isCreditPaused(row);
  const cullOnly = judgeSaved || (creditPaused && row.cull_saved_only === 1);
  const db = getDb();
  db.exec("BEGIN");
  try {
    if (judgeSaved) {
      const changed = db.prepare(`UPDATE images SET verdict='pending', verdict_source='pending', reason='Judging QA...', cull_json=NULL
        WHERE ${candidatesFor(row)}`).run(id);
      if (!changed.changes) { db.exec("ROLLBACK"); return false; }
    } else if (creditPaused || row.culling_mode !== "manual" || row.status === "failed") {
      db.prepare(`UPDATE images SET verdict='pending', verdict_source='pending', reason='Judging QA...'
        WHERE job_id=? AND file_rel IS NOT NULL AND export_path IS NULL AND verdict_source='qa'
        AND (verdict='error' OR (verdict='reject' AND reason IN (?,?)))`)
        .run(id, OPENROUTER_CREDIT_MESSAGE, STOPPED_QA_REASON);
    }
    if (judgeSaved) db.prepare("UPDATE jobs SET cull_return_status=? WHERE id=?").run(row.status, id);
    const changed = db.prepare(`UPDATE jobs SET status='running', error=NULL, cull_saved_only=?,
      pipeline_stage='generate', generation_activity=NULL,
      kept_count=(SELECT COUNT(*) FROM images WHERE job_id=? AND verdict='keep'), updated_at=?
      WHERE id=? AND status=?`).run(Number(cullOnly), id, now(), id, row.status);
    if (!changed.changes) { db.exec("ROLLBACK"); return false; }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  appendBatchLog(row, "INFO", judgeSaved ? "Started culling saved images." : "Batch resumed.");
  return true;
}

export function rememberMidjourneyJob(jobId: string, slotIndex: number, remoteId: string): void {
  getDb().prepare("INSERT INTO mj_pending_jobs(job_id,slot_index,remote_id) VALUES (?,?,?)").run(jobId, slotIndex, remoteId);
}

export function listPendingMidjourneyJobs(jobId: string): { slot_index: number; remote_id: string }[] {
  return getDb().prepare("SELECT slot_index,remote_id FROM mj_pending_jobs WHERE job_id=? ORDER BY slot_index")
    .all(jobId) as { slot_index: number; remote_id: string }[];
}

export function finishMidjourneyDownload(jobId: string, slotIndex: number): void {
  getDb().prepare("DELETE FROM mj_pending_jobs WHERE job_id=? AND slot_index=?").run(jobId, slotIndex);
}

export function saveMidjourneyReview(imageId: string, review: ReviewResult): void {
  getDb().prepare("UPDATE images SET mj_review_json=? WHERE id=? AND verdict='pending'")
    .run(JSON.stringify(review), imageId);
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
    keywordWaitConnection: string | null;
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
        keyword_status = ?, keyword_error = ?, keyword_wait_connection = ?, keyword_credits = ?, pipeline_stage = ?, updated_at = ?
      WHERE id = ?`,
    )
    .run(
      patch.status ?? current.status,
      patch.keptCount ?? current.kept_count,
      patch.attemptCount ?? current.attempt_count,
      patch.error === undefined ? current.error : patch.error,
      patch.keywordStatus ?? current.keyword_status,
      patch.keywordError === undefined ? current.keyword_error : patch.keywordError,
      patch.keywordWaitConnection === undefined ? current.keyword_wait_connection : patch.keywordWaitConnection,
      patch.keywordCredits === undefined
        ? current.keyword_credits
        : patch.keywordCredits,
      patch.pipelineStage ?? current.pipeline_stage ?? "generate",
      now(),
      id,
    );
  for (const [label, value, previous] of [
    ["Batch error", patch.error, current.error],
    ["Delivery error", patch.keywordError, current.keyword_error],
  ]) {
    if (value && value !== previous) appendBatchLog(current, "ERROR", `${label}: ${value}`);
  }
  if ((patch.pipelineStage && patch.pipelineStage !== current.pipeline_stage) || (patch.status && patch.status !== current.status)) {
    appendBatchLog(current, "INFO", `State: ${patch.status ?? current.status}; stage=${patch.pipelineStage ?? current.pipeline_stage}; kept=${patch.keptCount ?? current.kept_count}; generated=${patch.attemptCount ?? current.attempt_count}`);
  }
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

/** Older batches capture their compatible settings the first time they need metadata. */
export function keywordingForJob(row: JobRow, legacy: () => KeywordingOptions): KeywordingOptions {
  if (row.keywording_json) return parseKeywordingOptions(JSON.parse(row.keywording_json));
  const options = legacy();
  const saved = getDb().prepare("UPDATE jobs SET keywording_json = ? WHERE id = ? AND keywording_json IS NULL")
    .run(JSON.stringify(options), row.id);
  if (saved.changes) return options;
  const stored = getJobRow(row.id)?.keywording_json;
  return stored ? parseKeywordingOptions(JSON.parse(stored)) : options;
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
  previewPath?: string | null;
  verdict: Verdict;
  verdictSource: "qa" | "override" | "generation" | "pending";
  reason: string;
  cullDefects?: CullDefect[];
}): void {
  if (input.verdict === "keep" && input.verdictSource === "qa" && isUnjudgedReason(input.reason)) {
    input = { ...input, verdict: "error" };
  }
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
  if (input.previewPath) db.prepare("UPDATE images SET preview_path = ? WHERE id = ?").run(input.previewPath, input.id);
  const job = getJobRow(input.jobId);
  if (job) appendBatchLog(job, input.verdict === "error" ? "ERROR" : "INFO",
    `Image ${input.id}: ${input.verdict}; source=${input.verdictSource}; ${input.reason}`);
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
    verdictSource: row.verdict_source === "qa" && row.reason === "Manual review" ? "generation" : row.verdict_source,
    reason: row.reason,
    cullDefects: readCullDefects(row.cull_json),
    title: row.title,
    metadataWritePending: row.pending_keyword_json != null,
    description: row.description,
    keywords: row.keywords_json
      ? (JSON.parse(row.keywords_json) as string[])
      : null,
    agencyReady: agencyFileReady(row.agency_rel),
    exportPath: row.export_path ?? null,
    previewPath: row.preview_path ?? null,
    upscaleStatus:
      row.upscale_status === "done" || row.upscale_status === "skipped" || row.upscale_status === "failed"
        ? row.upscale_status
        : null,
  };
}

function agencyFileReady(agencyRel: string | null | undefined): boolean {
  if (!agencyRel) return false;
  try {
    // Generated JPEGs are runtime data, not files to include in the server bundle.
    return fs.existsSync(/* turbopackIgnore: true */ absoluteImagePath(agencyRel));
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
  // The desktop shell chooses this data directory at runtime.
  const root = path.resolve(/* turbopackIgnore: true */ dataDir());
  const absolute = path.resolve(root, fileRel);
  if (!absolute.startsWith(root + path.sep)) {
    throw new Error("Invalid image path");
  }
  return absolute;
}

/** Legacy technical failures are unjudged, even if an older version saved Keep. */
export function healParserMisses(jobId: string): number {
  const rows = getDb()
    .prepare("SELECT id, reason FROM images WHERE job_id = ? AND verdict IN ('reject', 'keep') AND verdict_source = 'qa'")
    .all(jobId) as { id: string; reason: string | null }[];
  const ids = rows.filter((row) => isUnjudgedReason(row.reason)).map((row) => row.id);
  if (ids.length === 0) return 0;
  const db = getDb();
  db.exec("BEGIN");
  try {
    const update = db.prepare(
      "UPDATE images SET verdict = 'error', verdict_source = 'qa', reason = ?, cull_json = NULL, mj_review_json = NULL WHERE id = ? AND verdict IN ('reject', 'keep')",
    );
    let changed = 0;
    for (const id of ids) {
      const result = update.run(QA_ERROR_REASON, id);
      changed += Number(result.changes);
    }
    if (changed > 0) {
      db.prepare("UPDATE jobs SET kept_count = (SELECT COUNT(*) FROM images WHERE job_id = ? AND verdict = 'keep'), updated_at = ? WHERE id = ?").run(jobId, now(), jobId);
    }
    db.exec("COMMIT");
    const job = getJobRow(jobId);
    if (job) appendBatchLog(job, "WARN", `${changed} legacy technical verdicts marked Not judged.`);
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
    midjourney: isMidjourneyModel(fresh.model_id) ? readMidjourneySettings(fresh.mj_json) : undefined,
    autoKeyword: fresh.auto_keyword === 1,
    safetyCap: fresh.safety_cap,
    status: isCreditPaused(fresh) ? "paused" : fresh.status,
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
    background: fresh.background || "scene",
    outputFolder: fresh.output_folder ?? null,
    upscaleEnabled: fresh.upscale_enabled !== 0,
    cullingMode: fresh.culling_mode === "manual" ? "manual" : "auto",
    cullSavedOnly: fresh.cull_saved_only === 1,
    canResume: canResumeStopped(fresh),
    canJudgeSaved: canJudgeSaved(fresh) && hasSavedCullingCandidates(fresh.id),
    labSample: fresh.lab_sample !== 0,
    pipelineStage:
      fresh.pipeline_stage === "keyword" || fresh.pipeline_stage === "export" || fresh.pipeline_stage === "done"
        ? fresh.pipeline_stage
        : "generate",
    generationActivity: ["waiting", "downloading", "saving", "unavailable"].includes(fresh.generation_activity || "")
      ? fresh.generation_activity as JobView["generationActivity"] : null,
    createdAt: fresh.created_at,
    updatedAt: fresh.updated_at,
    images: listImages(fresh.id),
    upscale: currentUpscale(fresh.id),
  };
}

export function listJobSummaries(limit = 12, samplesOnly = false): JobSummary[] {
  const rows = getDb()
    .prepare("SELECT * FROM jobs WHERE lab_sample=? ORDER BY created_at DESC LIMIT ?")
    .all(samplesOnly ? 1 : 0, limit) as JobRow[];
  return rows.map((row) => {
    healParserMisses(row.id);
    const fresh = getJobRow(row.id) ?? row;
    const model = getModel(fresh.model_id);
    return {
      id: fresh.id,
      orderText: fresh.order_text,
      targetCount: fresh.target_count,
      modelName: model?.name ?? fresh.model_id,
      status: isCreditPaused(fresh) ? "paused" : fresh.status,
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
  const rows = getDb()
    .prepare(
      `SELECT id, file_rel FROM images
       WHERE job_id = ? AND file_rel IS NOT NULL
       ORDER BY CASE verdict WHEN 'keep' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, slot_index, created_at`,
    )
    .all(jobId) as { id: string; file_rel: string }[];
  return rows.find((row) => agencyFileReady(row.file_rel))?.id ?? null;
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
  if (row.verdict !== "keep" && row.verdict !== "reject" &&
      !(row.verdict === "error" && row.verdict_source === "qa" && agencyFileReady(row.file_rel))) return null;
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

type ImageKeywords = { title: string; description: string; keywords: string[] };

export function stageImageKeywords(imageId: string, meta: ImageKeywords): void {
  const { title, description, keywords } = meta;
  getDb().prepare("UPDATE images SET pending_keyword_json = ? WHERE id = ?")
    .run(JSON.stringify({ title, description, keywords }), imageId);
}

export function saveImageKeywords(
  imageId: string,
  meta: ImageKeywords,
): void {
  getDb()
    .prepare(
      `UPDATE images SET title = ?, description = ?, keywords_json = ?, pending_keyword_json = NULL WHERE id = ?`,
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
  if (input.verdict === "keep" && input.verdictSource !== "generation" && isUnjudgedReason(input.reason)) {
    input = { ...input, verdict: "error", verdictSource: "qa" };
  }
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
    if (changed) {
      const job = getJobRow(row.job_id);
      if (job) appendBatchLog(job, input.verdict === "error" ? "ERROR" : "INFO", `Image ${imageId}: ${input.verdict}; source=${input.verdictSource ?? "qa"}; ${input.reason}`);
    }
    return changed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Unfinished QA has no verdict. It never becomes a Keep or a visual Reject. */
export function rejectPendingImages(jobId: string, reason: string): number {
  const result = getDb()
    .prepare(
      `UPDATE images SET verdict = 'error', verdict_source = 'qa', reason = ?, cull_json = NULL
       WHERE job_id = ? AND verdict = 'pending'`,
    )
    .run(reason, jobId);
  const row = getJobRow(jobId);
  if (row && Number(result.changes) > 0) appendBatchLog(row, "WARN", `${result.changes} images not judged: ${reason}`);
  return Number(result.changes);
}

export function saveImageExportPath(imageId: string, exportPath: string): void {
  getDb().prepare("UPDATE images SET export_path = ? WHERE id = ?").run(exportPath, imageId);
  logImageExport(imageId, exportPath);
}

export function completeImageExport(imageId: string, exportPath: string, agencyRel: string, status: "skipped" | "done"): void {
  getDb().prepare("UPDATE images SET export_path = ?, agency_rel = ?, upscale_status = ? WHERE id = ?")
    .run(exportPath, agencyRel, status, imageId);
  logImageExport(imageId, exportPath);
}

function logImageExport(imageId: string, exportPath: string): void {
  const image = getImageRow(imageId);
  const row = image ? getJobRow(image.job_id) : null;
  if (row) appendBatchLog(row, "INFO", `Exported image ${imageId}: ${path.basename(exportPath)}`);
}

export function clearImagePreviewPath(imageId: string): void {
  getDb().prepare("UPDATE images SET preview_path = NULL WHERE id = ?").run(imageId);
}

export function clearImageExportPath(imageId: string): void {
  getDb().prepare("UPDATE images SET export_path = NULL WHERE id = ?").run(imageId);
}
