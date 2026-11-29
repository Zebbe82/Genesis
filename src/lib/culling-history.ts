import fs from "node:fs/promises";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { absoluteImagePath, getDb } from "./db";
import { isUnjudgedReason } from "./cull-reason";
import { fileIdentity, hashFolderFile } from "./folder-files";

type Decision = { verdict: "keep" | "reject"; reason: string };
type HistoryEntry = Decision & { owner: string };

function statements() {
  const conn = getDb();
  if (!queries || queries.conn !== conn) {
    conn.exec(`CREATE TABLE IF NOT EXISTS culling_history (
      digest TEXT PRIMARY KEY, owner TEXT NOT NULL, verdict TEXT NOT NULL, reason TEXT NOT NULL)`);
    queries = { conn,
      find: conn.prepare("SELECT owner, verdict, reason FROM culling_history WHERE digest=?"),
      insert: conn.prepare("INSERT OR IGNORE INTO culling_history(digest,owner,verdict,reason) VALUES(?,?,?,?)"),
    };
  }
  return queries;
}
let queries: { conn: DatabaseSync; find: StatementSync; insert: StatementSync } | undefined;

export function previousDecision(digest: string) {
  return statements().find.get(digest) as HistoryEntry | undefined;
}

export function rememberDecision(digest: string, owner: string, decision: Decision) {
  statements().insert.run(digest, owner, decision.verdict, decision.reason);
}

// Old folder batches already recorded SHA-256 alongside each completed decision.
export function importFolderDecisions() {
  statements().conn.exec(`INSERT OR IGNORE INTO culling_history(digest,owner,verdict,reason)
    SELECT digest,run,verdict,reason FROM folder_items WHERE digest<>'' AND verdict IN ('keep','reject')`);
}

// Earlier generation batches have private copies of the native JPEG and the final export.
// Only read candidates with a matching size, never trust a user-editable export path.
export async function findGeneratedDecisions(images: {digest: string; size: bigint}[]) {
  const unknown = new Map<bigint, Set<string>>();
  for (const { digest, size } of images) {
    if (!digest || previousDecision(digest)) continue;
    if (!unknown.has(size)) unknown.set(size, new Set());
    unknown.get(size)!.add(digest);
  }
  if (!unknown.size) return;
  const rows = getDb().prepare(`SELECT i.file_rel,i.agency_rel,i.verdict,i.reason,i.job_id FROM images i
    JOIN jobs j ON j.id=i.job_id WHERE j.simulation=0 AND i.verdict IN ('keep','reject')
    AND (i.verdict_source='override' OR (i.verdict_source='qa' AND (j.culling_mode<>'manual' OR i.mj_review_json IS NOT NULL OR j.cull_saved_only=1)))
    AND i.reason NOT IN ('Manual review','The keep target was reached before this image was judged.')`).all() as
    (Decision & {file_rel: string | null; agency_rel: string | null; job_id: string})[];
  for (const row of rows) {
    if (isUnjudgedReason(row.reason)) continue;
    for (const rel of new Set([row.file_rel, row.agency_rel])) {
      if (!rel) continue;
      const file = absoluteImagePath(rel);
      const stat = await fs.lstat(file, { bigint: true }).catch(() => null);
      if (!stat?.isFile()) continue;
      const candidates = unknown.get(stat.size);
      if (!candidates) continue;
      const digest = await hashFolderFile(file, fileIdentity(stat)).catch(() => "");
      if (!candidates.delete(digest)) continue;
      rememberDecision(digest, row.job_id, row);
      if (!candidates.size) unknown.delete(stat.size);
      if (!unknown.size) return;
    }
  }
}
