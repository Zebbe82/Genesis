import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { dataDir, getDb } from "./db";
import { ChangedFileError, checkRoot, fileDigest, fileIdentity, hashFolderFile, moveRejected, readFolderFile, supportedImage, type FolderMode } from "./folder-files";
import { previousDecision, rememberDecision, findGeneratedDecisions, importFolderDecisions } from "./culling-history";
import { reviewImage } from "./qa";
import { accountingObserver, qaCostSummary, reconcileQaCosts } from "./qa-costs";
import { isOpenRouterCreditError, openRouterConfigured } from "./openrouter";
import { QA_DOUBT_REASON } from "./cull-reason";

type Run = { id: string; root: string; root_identity: string; status: "ready" | "running" | "paused" | "done"; mode: FolderMode; message: string };
type Item = { id: string; name: string; identity: string; verdict: "pending" | "keep" | "reject" | "unjudged" | "skipped"; disposition: string; digest: string; reason: string; thumbnail: number };
type FolderDecision = { owner: string; verdict: "keep" | "reject"; reason: string };
const inFlight = (globalThis as typeof globalThis & { __folderDigestChecks?: Map<string, Promise<FolderDecision>> }).__folderDigestChecks ??= new Map();
const workers = (globalThis as typeof globalThis & { __folderChecks?: Map<string, AbortController> }).__folderChecks ??= new Map();
const initialized = new WeakSet<object>();

function db() {
  const conn = getDb();
  if (!initialized.has(conn)) {
    conn.exec(`CREATE TABLE IF NOT EXISTS folder_runs (
      id TEXT PRIMARY KEY, root TEXT NOT NULL, root_identity TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ready',
      mode TEXT NOT NULL DEFAULT 'recycle', message TEXT NOT NULL DEFAULT '', created_at TEXT);
      CREATE TABLE IF NOT EXISTS folder_items (
      id TEXT PRIMARY KEY, run TEXT NOT NULL, name TEXT NOT NULL, identity TEXT NOT NULL, verdict TEXT NOT NULL DEFAULT 'pending',
      disposition TEXT NOT NULL DEFAULT '', digest TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', thumbnail INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS folder_items_run ON folder_items(run, verdict);
      CREATE UNIQUE INDEX IF NOT EXISTS folder_active_root ON folder_runs(root COLLATE NOCASE) WHERE status <> 'done';`);
    if (!conn.prepare("PRAGMA table_info(folder_runs)").all().some(column => column.name === "created_at")) {
      conn.exec("ALTER TABLE folder_runs ADD COLUMN created_at TEXT");
      if (conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qa_calls'").get()) {
        conn.exec(`UPDATE folder_runs SET created_at=(SELECT MIN(started_at) FROM qa_calls
          WHERE owner_type='folder' AND owner_id=folder_runs.id)`);
      }
    }
    importFolderDecisions();
    initialized.add(conn);
  }
  return conn;
}

function getRun(id: string) {
  const row = db().prepare("SELECT * FROM folder_runs WHERE id=?").get(id) as Run | undefined;
  if (!row) throw new Error("Folder batch not found.");
  if (row.status === "running" && !workers.has(id)) {
    row.status = "paused";
    row.message = "The app closed during this check. Resume to continue.";
    db().prepare("UPDATE folder_runs SET status=?, message=? WHERE id=?").run(row.status, row.message, id);
  }
  return row;
}

export async function scanFolder(folder: string) {
  const root = await fs.realpath(folder);
  const previous = db().prepare("SELECT id FROM folder_runs WHERE root=? COLLATE NOCASE AND status<>'done'").get(root);
  if (previous) return folderView(String(previous.id));
  const directory = await fs.stat(root, { bigint: true });
  const images = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isFile() || !supportedImage.test(entry.name)) continue;
    const stat = await fs.lstat(path.join(root, entry.name), { bigint: true }).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stat?.isFile()) continue;
    const identity = fileIdentity(stat);
    const digest = await hashFolderFile(path.join(root, entry.name), identity).catch(() => "");
    images.push({ name: entry.name, identity, digest, size: stat.size });
  }
  if (!images.length) throw new Error("No supported images in this folder.");
  await findGeneratedDecisions(images);
  const bin = path.join(path.parse(root).root, "$Recycle.Bin");
  const hasBin = !root.startsWith("\\\\") && await fs.lstat(bin).then(stat => stat.isDirectory(), () => false);
  let id: string;
  const conn = db();
  conn.exec("BEGIN IMMEDIATE");
  try {
    const active = conn.prepare("SELECT id FROM folder_runs WHERE root=? COLLATE NOCASE AND status<>'done'").get(root);
    if (active) {
      id = String(active.id);
    } else {
      id = crypto.randomUUID();
      conn.prepare("INSERT INTO folder_runs(id, root, root_identity, created_at, mode, message) VALUES(?,?,?,?,?,?)")
        .run(id, root, [directory.dev, directory.ino].join(":"), new Date().toISOString(), hasBin ? "recycle" : "folder",
          hasBin ? "" : "Windows Recycle Bin could not be confirmed for this location. The _Rejected subfolder is selected.");
      const insert = conn.prepare("INSERT INTO folder_items(id,run,name,identity,digest,verdict) VALUES(?,?,?,?,?,?)");
      let pending = 0;
      for (const item of images.sort((a,b) => a.name.localeCompare(b.name))) {
        const known = previousDecision(item.digest);
        if (!known) pending++;
        insert.run(crypto.randomUUID(), id, item.name, item.identity, item.digest, known ? "skipped" : "pending");
      }
      if (!pending) conn.prepare("UPDATE folder_runs SET status='done',message='' WHERE id=?").run(id);
    }
    conn.exec("COMMIT");
  } catch (error) { conn.exec("ROLLBACK"); throw error; }
  return folderView(id);
}

export function folderHistory() {
  return db().prepare(`SELECT id,root,created_at AS createdAt,rowid AS scanNumber,
    (SELECT COUNT(*) FROM folder_items WHERE run=folder_runs.id) AS imageCount
    FROM folder_runs ORDER BY rowid DESC`).all() as
    { id: string; root: string; createdAt: string | null; scanNumber: number; imageCount: number }[];
}

export const folderThumb = (id: string) => {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Invalid preview.");
  return path.join(dataDir(), "folder-previews", id + ".jpg");
};

export function folderView(id: string, page = 0) {
  const run = getRun(id);
  const counts = db().prepare(`SELECT COUNT(*) AS total, COUNT(CASE WHEN verdict='keep' THEN 1 END) AS kept,
    COUNT(CASE WHEN verdict='reject' THEN 1 END) AS rejected, COUNT(CASE WHEN verdict='unjudged' THEN 1 END) AS unjudged,
    COUNT(CASE WHEN disposition IN ('recycled','filed') THEN 1 END) AS moved,
    COUNT(CASE WHEN disposition='blocked' THEN 1 END) AS blocked, COUNT(CASE WHEN verdict='pending' THEN 1 END) AS pending,
    COUNT(CASE WHEN verdict='skipped' THEN 1 END) AS skipped,
    COUNT(DISTINCT CASE WHEN verdict='pending' THEN COALESCE(NULLIF(digest,''),id) END) AS pendingUnique
    FROM folder_items WHERE run=?`).get(id) as Record<"total"|"kept"|"rejected"|"unjudged"|"moved"|"blocked"|"pending"|"skipped"|"pendingUnique", number>;
  const items = db().prepare("SELECT id,name,verdict,disposition,reason,thumbnail FROM folder_items WHERE run=? ORDER BY rowid LIMIT 24 OFFSET ?")
    .all(id, page * 24) as Pick<Item, "id"|"name"|"verdict"|"disposition"|"reason"|"thumbnail">[];
  const cost = qaCostSummary("folder", id);
  if (run.status !== "running" && cost.billingState === "updating") void reconcileQaCosts("folder", id).catch(() => {});
  return { id, root: run.root, status: run.status, mode: run.mode, message: run.message, counts, items, cost, page, busy: workers.has(id) };
}
export type FolderView = ReturnType<typeof folderView>;

async function recycle(file: string, digest: string) {
  const url = process.env.LOTTO_MJ_BRIDGE;
  const token = process.env.LOTTO_MJ_BRIDGE_TOKEN;
  if (!url || !token) throw new Error("Windows Recycle Bin unavailable.");
  const response = await fetch(url + "/recycle-cull-file", { method: "POST", headers: { "x-genesis-mj": token },
    body: JSON.stringify({ file, digest }) });
  if (!response.ok || (await response.json()).recycled !== true) throw new Error("Recycle Bin unavailable.");
}

async function checkOnce(bytes: Buffer, item: Item, runId: string, signal: AbortSignal): Promise<FolderDecision> {
  const known = previousDecision(item.digest);
  if (known) return known;
  const pending = inFlight.get(item.digest);
  if (pending) {
    try { return await pending; }
    catch (error) {
      // A different batch may have paused its inspection. This batch still owns its work.
      if (signal.aborted || !(error instanceof Error && error.name === "AbortError")) throw error;
      return checkOnce(bytes, item, runId, signal);
    }
  }
  signal.throwIfAborted();
  const inspection = reviewImage(bytes, null, undefined, undefined, signal, undefined, accountingObserver("folder", runId, item.id))
    .then(result => {
      rememberDecision(item.digest, runId, result);
      return { owner: runId, verdict: result.verdict, reason: result.reason };
    }).finally(() => inFlight.delete(item.digest));
  inFlight.set(item.digest, inspection);
  return inspection;
}

async function processFolder(run: Run, control: AbortController, onlyIds?: Set<string>) {
  const conn = db();
  const queue = conn.prepare("SELECT * FROM folder_items WHERE run=? AND (verdict='pending' OR (verdict='reject' AND disposition='waiting')) ORDER BY rowid").all(run.id) as Item[];
  const update = conn.prepare("UPDATE folder_items SET verdict=?, reason=?, disposition=? WHERE id=?");
  let index = 0;
  let failures = 0;
  let message = "";
  const pause = (why: string) => { message ||= why; control.abort(); };
  const work = async () => {
    while (!control.signal.aborted && index < queue.length) {
      const item = queue[index++];
      if (onlyIds && !onlyIds.has(item.id)) continue;
      if (item.verdict === "pending") {
        let bytes: Buffer;
        try { await checkRoot(run.root, run.root_identity); }
        catch { pause("Folder unavailable. Reconnect it and resume."); return; }
        try {
          bytes = await readFolderFile(path.join(run.root, item.name), item.identity);
          const digest = fileDigest(bytes);
          if (item.digest && item.digest !== digest) throw new ChangedFileError("File changed since scan.");
          item.digest = digest;
          const metadata = await sharp(bytes).metadata();
          if ((metadata.pages ?? 1) > 1) {
            update.run("unjudged", "Multi-page or animated file. Original preserved.", "", item.id);
            continue;
          }
          const thumb = folderThumb(item.id);
          await fs.mkdir(path.dirname(thumb), { recursive: true });
          await sharp(bytes).rotate().flatten({ background: "white" }).resize(320, 240, { fit: "inside", withoutEnlargement: true }).jpeg().toFile(thumb);
          conn.prepare("UPDATE folder_items SET thumbnail=1,digest=? WHERE id=?").run(item.digest, item.id);
        } catch {
          update.run("unjudged", "File missing, changed or unreadable.", "", item.id);
          continue;
        }
        try {
          const result = await checkOnce(bytes, item, run.id, control.signal);
          control.signal.throwIfAborted();
          if (result.owner !== run.id) {
            update.run("skipped", "", "", item.id);
            continue;
          }
          if (result.verdict === "keep") {
            const unchanged = await readFolderFile(path.join(run.root, item.name), item.identity)
              .then(current => fileDigest(current) === item.digest, () => false);
            if (!unchanged) {
              update.run("unjudged", "File changed during inspection. Original preserved.", "", item.id);
              continue;
            }
          }
          item.verdict = result.verdict;
          update.run(result.verdict, result.reason, result.verdict === "reject" ? "waiting" : "", item.id);
          failures = 0;
        } catch (error) {
          if (control.signal.aborted) return;
          if (isOpenRouterCreditError(error)) { pause("Add OpenRouter credits and resume."); return; }
          const uncertain = error instanceof Error && error.message === QA_DOUBT_REASON;
          update.run("unjudged", uncertain ? "No definite defect could be established." : "Quality check unavailable.", "", item.id);
          if (!uncertain && ++failures >= 3) pause("Quality checks are temporarily unavailable. Resume when the connection is ready.");
          continue;
        }
      }
      if (item.verdict !== "reject" || control.signal.aborted) continue;
      try {
        await moveRejected({ ...item, run: run.id, root: run.root, rootIdentity: run.root_identity, mode: run.mode }, recycle);
        conn.prepare("UPDATE folder_items SET disposition=? WHERE id=?").run(run.mode === "folder" ? "filed" : "recycled", item.id);
      } catch (error) {
        if (error instanceof ChangedFileError) {
          update.run("unjudged", "File changed since inspection. Original preserved.", "", item.id);
          continue;
        }
        conn.prepare("UPDATE folder_items SET disposition='blocked' WHERE id=?").run(item.id);
        pause("A rejected file could not be moved safely. Check the folder or choose _Rejected and resume.");
      }
    }
  };
  try {
    await checkRoot(run.root, run.root_identity);
    // Manifests saved by earlier versions only hashed a file after inspection.
    const legacy = [];
    for (const item of queue) {
      if (control.signal.aborted) break;
      if (item.verdict !== "pending" || item.digest || (onlyIds && !onlyIds.has(item.id))) continue;
      const file = path.join(run.root, item.name);
      const stat = await fs.lstat(file, { bigint: true }).catch(() => null);
      if (!stat?.isFile() || fileIdentity(stat) !== item.identity) continue;
      const digest = await hashFolderFile(file, item.identity).catch(() => "");
      if (digest) {
        legacy.push({ digest, size: stat.size });
        item.digest = digest;
      }
    }
    if (legacy.length) await findGeneratedDecisions(legacy);
    await Promise.allSettled(Array.from({ length: 4 }, () => work().catch(() => pause("Folder check interrupted. Resume to continue."))));
  } catch { pause("Folder unavailable. Reconnect it and resume."); }
  finally {
    const outstanding = conn.prepare("SELECT 1 FROM folder_items WHERE run=? AND (verdict='pending' OR (verdict='reject' AND disposition IN ('waiting','blocked'))) LIMIT 1").get(run.id);
    conn.prepare("UPDATE folder_runs SET status=?, message=? WHERE id=?").run(control.signal.aborted || outstanding ? "paused" : "done", message, run.id);
    workers.delete(run.id);
  }
}

export async function decideFolderItem(id: string, itemId: string, verdict: "keep" | "reject", mode?: FolderMode) {
  const run = getRun(id);
  const conn = db();
  const item = conn.prepare("SELECT * FROM folder_items WHERE id=? AND run=?").get(itemId, id) as Item | undefined;
  if (!item?.thumbnail || !item.digest || item.verdict !== "unjudged" || workers.has(id)) throw new Error("This file is unavailable for a manual decision.");
  await checkRoot(run.root, run.root_identity);
  const bytes = await readFolderFile(path.join(run.root, item.name), item.identity);
  if (fileDigest(bytes) !== item.digest) throw new Error("The original has changed. Scan it in a new batch.");
  if (workers.has(id)) throw new Error("Pause the batch before changing a verdict.");
  run.mode = mode ?? run.mode;
  conn.exec("BEGIN IMMEDIATE");
  try {
    const changed = conn.prepare("UPDATE folder_items SET verdict=?,reason=?,disposition=? WHERE id=? AND verdict='unjudged'").run(
      verdict, verdict === "keep" ? "Kept manually." : "Rejected manually.", verdict === "reject" ? "waiting" : "", itemId);
    if (!changed.changes) throw new Error("The verdict has already changed.");
    rememberDecision(item.digest, id, { verdict, reason: verdict === "keep" ? "Kept manually." : "Rejected manually." });
    if (verdict === "reject") conn.prepare("UPDATE folder_runs SET status='running',mode=?,message='' WHERE id=?").run(run.mode, id);
    conn.exec("COMMIT");
  } catch (error) { conn.exec("ROLLBACK"); throw error; }
  if (verdict === "reject") startFolderWorker(run, new Set([itemId]));
  return folderView(id);
}

function startFolderWorker(run: Run, onlyIds?: Set<string>) {
  const control = new AbortController();
  workers.set(run.id, control);
  void processFolder(run, control, onlyIds).catch(() => workers.delete(run.id));
}

export function controlFolder(id: string, action: "start"|"resume"|"retry"|"pause", mode?: FolderMode) {
  const run = getRun(id);
  if (action === "pause") { workers.get(id)?.abort(); return folderView(id); }
  if (workers.has(id)) return folderView(id);
  if ((action === "start" && run.status !== "ready") || (action === "resume" && run.status !== "paused") ||
      (action === "retry" && !["paused","done"].includes(run.status))) throw new Error("Action unavailable for this batch.");
  if (!openRouterConfigured()) throw new Error("Add your OpenRouter key in Connections.");
  const conn = db();
  const onlyIds = action === "retry" ? new Set(conn.prepare("SELECT id FROM folder_items WHERE run=? AND verdict='unjudged'").all(id).map(row => String(row.id))) : undefined;
  conn.exec("BEGIN IMMEDIATE");
  try {
    if (action === "retry") conn.prepare("UPDATE folder_items SET verdict='pending',reason='' WHERE run=? AND verdict='unjudged'").run(id);
    if (action === "resume") conn.prepare("UPDATE folder_items SET disposition='waiting' WHERE run=? AND disposition='blocked'").run(id);
    run.mode = mode ?? run.mode;
    conn.prepare("UPDATE folder_runs SET status='running',mode=?,message='' WHERE id=?").run(run.mode, id);
    conn.exec("COMMIT");
  } catch (error) { conn.exec("ROLLBACK"); throw error; }
  startFolderWorker(run, onlyIds);
  return folderView(id);
}
