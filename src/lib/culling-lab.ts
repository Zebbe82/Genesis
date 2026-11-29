import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { parseCreative, type CreativeControls } from "./creative";
import { QA_DOUBT_REASON } from "./cull-reason";
import { absoluteImagePath, getDb, getJobRow, readBrief, readPlan, type JobRow } from "./db";
import { labEnabled } from "./lab-enabled";
import { LAB_PROFILES, type LabProfile, type LabResult, type LabRunView, type LabView } from "./lab-types";
import { isOpenRouterCreditError, openRouterConfigured } from "./openrouter";
import { accountingObserver, qaCostSummary, reconcileQaCosts } from "./qa-costs";
import { reviewImage } from "./qa";
import { batchWorkInProgress } from "./runner";
import type { Brief } from "./types";

type Candidate = { id: string; slotIndex: number; file: string; style: string };
type FrozenImage = { id: string; slotIndex: number; file: string; sha256: string; context: string };
type RunRow = Pick<LabRunView, "id" | "profileId" | "status" | "startedAt" | "finishedAt">;

export class LabError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const globalLab = globalThis as typeof globalThis & {
  __devCullingState?: {
    boot: string; initialized: WeakSet<DatabaseSync>;
    freezes: Map<string, Promise<FrozenImage[]>>; active: number; waiting: (() => void)[];
  };
};
const state = globalLab.__devCullingState ??= {
  boot: randomUUID(), initialized: new WeakSet<DatabaseSync>(),
  freezes: new Map<string, Promise<FrozenImage[]>>(), active: 0, waiting: [],
};
const now = () => new Date().toISOString();
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function db() {
  if (!labEnabled()) throw new LabError(404, "Sample not found.");
  const connection = getDb();
  if (!state.initialized.has(connection)) {
    connection.exec(`CREATE TABLE IF NOT EXISTS dev_lab_images (
      sample TEXT NOT NULL, ordinal INTEGER NOT NULL, id TEXT NOT NULL, slotIndex INTEGER NOT NULL,
      file TEXT NOT NULL, sha256 TEXT NOT NULL, context TEXT NOT NULL, PRIMARY KEY(sample,ordinal), UNIQUE(sample,id)
    ); CREATE TABLE IF NOT EXISTS dev_lab_runs (
      id TEXT PRIMARY KEY, sample TEXT NOT NULL, profileId TEXT NOT NULL, status TEXT NOT NULL, boot TEXT NOT NULL,
      startedAt TEXT NOT NULL, finishedAt TEXT, UNIQUE(sample,profileId)
    ); CREATE TABLE IF NOT EXISTS dev_lab_results (
      run TEXT NOT NULL, imageId TEXT NOT NULL, ordinal INTEGER NOT NULL, verdict TEXT NOT NULL DEFAULT 'pending',
      reason TEXT NOT NULL DEFAULT '', PRIMARY KEY(run,imageId)
    );`);
    // A previous process may have sent a paid request without persisting its response.
    // Only never-started images may be picked up when an interrupted run is resumed.
    connection.exec("BEGIN IMMEDIATE");
    try {
      connection.prepare(`UPDATE dev_lab_results SET verdict='error',reason='Interrupted before a verdict was saved.'
        WHERE verdict='working' AND run IN (SELECT id FROM dev_lab_runs WHERE status='running' AND boot!=?)`).run(state.boot);
      connection.prepare(`UPDATE dev_lab_runs SET status=CASE WHEN EXISTS
        (SELECT 1 FROM dev_lab_results WHERE run=dev_lab_runs.id AND verdict='pending') THEN 'interrupted' ELSE 'done' END,
        finishedAt=? WHERE status='running' AND boot!=?`).run(now(), state.boot);
      connection.exec("COMMIT");
    } catch (error) { connection.exec("ROLLBACK"); throw error; }
    state.initialized.add(connection);
  }
  return connection;
}

function sampleRow(id: string): JobRow {
  if (!labEnabled()) throw new LabError(404, "Sample not found.");
  const row = getJobRow(id);
  if (!row?.lab_sample) throw new LabError(404, "Sample not found.");
  return row;
}
function candidates(row: JobRow): Candidate[] {
  // On complete MJ jobs, exclude the extra images from the final four-image series.
  // A stopped generation can have saved files that were still waiting to be counted.
  return db().prepare(`SELECT id,slot_index AS slotIndex,file_rel AS file,style FROM images
    WHERE job_id=? AND file_rel IS NOT NULL AND (verdict='keep' OR (? IN ('failed','stopped') AND verdict='pending'))
    ORDER BY slot_index,created_at,id LIMIT ?`).all(row.id, row.status, row.target_count) as Candidate[];
}
function ready(row: JobRow, count: number) {
  return !batchWorkInProgress(row.id) && count > 0 &&
    ((row.status === "done" && count === row.target_count) || row.status === "failed" || row.status === "stopped");
}
function frozenImages(id: string): FrozenImage[] {
  return db().prepare("SELECT id,slotIndex,file,sha256,context FROM dev_lab_images WHERE sample=? ORDER BY ordinal").all(id) as FrozenImage[];
}
function runRows(id: string): RunRow[] {
  return db().prepare("SELECT id,profileId,status,startedAt,finishedAt FROM dev_lab_runs WHERE sample=? ORDER BY startedAt,id").all(id) as RunRow[];
}
export function getLabView(id: string): LabView {
  const row = sampleRow(id);
  const manifest = frozenImages(id);
  const images = manifest.length ? manifest : candidates(row);
  const runs = runRows(id).map((run) => {
    const results = db().prepare("SELECT imageId,verdict,reason FROM dev_lab_results WHERE run=? ORDER BY ordinal").all(run.id) as LabResult[];
    const costs = qaCostSummary("lab", run.id);
    if (run.status !== "running" && costs.billingState === "updating") {
      void reconcileQaCosts("lab", run.id).catch(() => undefined);
    }
    return { ...run, results, costs };
  });
  return { ready: ready(row, images.length), images: images.map(({ id, slotIndex }) => ({ id, slotIndex })), profiles: LAB_PROFILES, runs };
}
async function freeze(row: JobRow): Promise<FrozenImage[]> {
  const prior = frozenImages(row.id);
  if (prior.length && ready(row, prior.length)) return prior;
  const images = candidates(row);
  if (!ready(row, images.length)) throw new LabError(409, "Finish sample generation before judging.");
  const brief = readBrief(row);
  const plan = readPlan(row);
  const frozen: FrozenImage[] = [];
  for (const image of images) {
    const creative = parseCreative({ visualStyle: image.style, lighting: row.lighting, people: row.people,
      framing: row.framing, copySpace: row.copy_space, background: plan.find(slot => slot.index === image.slotIndex)?.background ?? row.background });
    const bytes = await readFile(absoluteImagePath(image.file)).catch(() => { throw new LabError(409, "A sample image is missing or unreadable."); });
    frozen.push({ ...image, sha256: digest(bytes), context: JSON.stringify({ brief, creative }) });
  }
  if (!ready(sampleRow(row.id), images.length)) throw new LabError(409, "Sample generation is still active.");
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    const insert = connection.prepare("INSERT INTO dev_lab_images(sample,ordinal,id,slotIndex,file,sha256,context) VALUES(?,?,?,?,?,?,?)");
    for (const [ordinal, image] of frozen.entries()) insert.run(row.id, ordinal, image.id, image.slotIndex, image.file, image.sha256, image.context);
    connection.exec("COMMIT");
  } catch (error) { connection.exec("ROLLBACK"); throw error; }
  return frozen;
}

function freezeOnce(row: JobRow) {
  const current = state.freezes.get(row.id);
  if (current) return current;
  const promise = freeze(row).finally(() => state.freezes.delete(row.id));
  state.freezes.set(row.id, promise);
  return promise;
}

// Bound total OpenRouter concurrency even when several samples or all six profiles run.
async function acquireSlot() {
  if (state.active < 6) state.active++;
  else await new Promise<void>(resolve => state.waiting.push(resolve));
}
function releaseSlot() {
  const next = state.waiting.shift();
  if (next) next();
  else state.active--;
}

async function judge(run: string, profile: LabProfile, images: FrozenImage[]) {
  const connection = db();
  const pending = new Set(connection.prepare("SELECT imageId FROM dev_lab_results WHERE run=? AND verdict='pending'").all(run).map(r => r.imageId));
  const todo = images.filter(image => pending.has(image.id));
  const claim = connection.prepare("UPDATE dev_lab_results SET verdict='working',reason='' WHERE run=? AND imageId=? AND verdict='pending'");
  const settle = connection.prepare("UPDATE dev_lab_results SET verdict=?,reason=? WHERE run=? AND imageId=?");
  let next = 0;
  let interrupted = false;
  let failures = 0;
  const workers = async () => {
    while (!interrupted && next < todo.length) {
      await acquireSlot();
      try {
        if (interrupted || next >= todo.length) return;
        const image = todo[next++];
        if (!claim.run(run, image.id).changes) continue;
        try {
          const bytes = await readFile(absoluteImagePath(image.file)).catch(() => { throw new LabError(409, "The original sample image is unavailable."); });
          if (digest(bytes) !== image.sha256) throw new LabError(409, "The original sample image has changed.");
          const { brief, creative } = JSON.parse(image.context) as { brief: Brief; creative: CreativeControls };
          const result = await reviewImage(bytes, brief, creative, undefined, undefined, undefined, accountingObserver("lab", run, image.id), profile);
          settle.run(result.verdict, result.reason, run, image.id);
          failures = 0;
        } catch (error) {
          if (isOpenRouterCreditError(error)) {
            interrupted = true;
            settle.run("pending", "Add OpenRouter credit to continue.", run, image.id);
          } else {
            const reason = error instanceof Error ? error.message : "The judge did not return a verdict.";
            settle.run("error", reason, run, image.id);
            if (reason === QA_DOUBT_REASON) failures = 0;
            else if (++failures >= 3) interrupted = true;
          }
        }
      } finally { releaseSlot(); }
    }
  };
  try {
    await Promise.allSettled(Array.from({ length: Math.min(2, todo.length) }, workers));
  } finally {
    connection.prepare("UPDATE dev_lab_results SET verdict='error',reason='Interrupted before a verdict was saved.' WHERE run=? AND verdict='working'").run(run);
    const remaining = connection.prepare("SELECT 1 FROM dev_lab_results WHERE run=? AND verdict='pending' LIMIT 1").get(run);
    connection.prepare("UPDATE dev_lab_runs SET status=?,finishedAt=? WHERE id=?").run(remaining ? "interrupted" : "done", now(), run);
  }
  await reconcileQaCosts("lab", run);
}

export async function startLabRuns(sampleId: string, ids: unknown): Promise<LabView> {
  const row = sampleRow(sampleId);
  if (!Array.isArray(ids) || !ids.length || ids.length > LAB_PROFILES.length ||
    ids.some(id => !LAB_PROFILES.some(profile => profile.id === id))) throw new LabError(400, "Choose one or more available judges.");
  if (!openRouterConfigured()) throw new LabError(409, "Add your OpenRouter key in Connections before judging.");
  const images = await freezeOnce(row);
  const connection = db();
  const launch: { id: string; profile: LabProfile }[] = [];
  connection.exec("BEGIN IMMEDIATE");
  try {
    for (const profile of LAB_PROFILES.filter(profile => ids.includes(profile.id))) {
      const existing = connection.prepare("SELECT id,status FROM dev_lab_runs WHERE sample=? AND profileId=?").get(sampleId, profile.id) as { id: string; status: string } | undefined;
      if (existing && existing.status !== "interrupted") continue;
      const id = existing?.id ?? randomUUID();
      if (existing) {
        connection.prepare("UPDATE dev_lab_runs SET status='running',finishedAt=NULL,boot=? WHERE id=?").run(state.boot, id);
      } else {
        connection.prepare("INSERT INTO dev_lab_runs(id,sample,profileId,status,boot,startedAt) VALUES(?,?,?,'running',?,?)").run(id, sampleId, profile.id, state.boot, now());
        const insert = connection.prepare("INSERT INTO dev_lab_results(run,imageId,ordinal) VALUES(?,?,?)");
        for (const [ordinal, image] of images.entries()) insert.run(id, image.id, ordinal);
      }
      launch.push({ id, profile });
    }
    connection.exec("COMMIT");
  } catch (error) { connection.exec("ROLLBACK"); throw error; }
  for (const { id, profile } of launch) {
    void judge(id, profile, images).catch(() => {
      connection.prepare("UPDATE dev_lab_runs SET status='interrupted',finishedAt=? WHERE id=? AND status='running'").run(now(), id);
    });
  }
  return getLabView(sampleId);
}

export async function refreshLabCosts(id: string) {
  sampleRow(id);
  await Promise.all(runRows(id).map(run => reconcileQaCosts("lab", run.id, true)));
  return getLabView(id);
}
