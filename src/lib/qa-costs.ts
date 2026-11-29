import { getDb } from "./db";
import { openRouterGenerationCharge } from "./openrouter";
import type { AccountingObserver } from "./openrouter-accounting";
import { redactSecrets } from "./redact";

export type CostOwner = "batch" | "lab" | "folder";
export type QaCostSummary = {
  currency: "USD";
  complete: boolean;
  confirmedUsd: number;
  requestCount: number;
  chargedRequestCount: number;
  unresolvedRequests: number;
  missingGenerationIds: number;
  billingState: "verified" | "updating" | "partial" | "unavailable";
  canRetry: boolean;
};
type CallRow = { id: string; generation_id: string | null; cost_nano_usd: number | null; check_attempts: number };
const MAX_CHECK_ATTEMPTS = 3;
const billingGlobal = globalThis as typeof globalThis & { __genesisQaBillingRuns?: Map<string, Promise<QaCostSummary>> };
const activeChecks = billingGlobal.__genesisQaBillingRuns ??= new Map();
const initialized = new WeakSet<object>();
function db() {
  const connection = getDb();
  if (!initialized.has(connection)) {
    connection.exec(`CREATE TABLE IF NOT EXISTS qa_calls (
      id TEXT PRIMARY KEY, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL, image_id TEXT NOT NULL,
      model TEXT NOT NULL, actual_model TEXT, generation_id TEXT, cost_nano_usd INTEGER,
      prompt_tokens INTEGER, completion_tokens INTEGER, reasoning_tokens INTEGER, duration_ms INTEGER,
      started_at TEXT NOT NULL, finished_at TEXT, cost_source TEXT, error TEXT, checked_at TEXT,
      check_attempts INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS qa_calls_owner ON qa_calls(owner_type, owner_id);`);
    const columns = connection.prepare("PRAGMA table_info(qa_calls)").all();
    if (!columns.some((column) => column.name === "check_attempts")) {
      connection.exec("ALTER TABLE qa_calls ADD COLUMN check_attempts INTEGER NOT NULL DEFAULT 0");
    }
    initialized.add(connection);
  }
  return connection;
}
function nanos(cost: number): number {
  const value = Math.round(cost * 1_000_000_000);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid accounting amount");
  return value;
}

export function accountingObserver(ownerType: CostOwner, ownerId: string, imageId: string): AccountingObserver {
  return (event) => {
    if (event.phase === "started") {
      db().prepare("INSERT INTO qa_calls(id,owner_type,owner_id,image_id,model,started_at) VALUES(?,?,?,?,?,?)")
        .run(event.callId, ownerType, ownerId, imageId, event.model, event.startedAt);
      return;
    }
    db().prepare(`UPDATE qa_calls SET actual_model=?,generation_id=?,cost_nano_usd=?,prompt_tokens=?,completion_tokens=?,reasoning_tokens=?,duration_ms=?,finished_at=?,cost_source=?,error=? WHERE id=?`)
      .run(event.actualModel ?? null, event.generationId ?? null, event.costUsd == null ? null : nanos(event.costUsd),
        event.promptTokens ?? null, event.completionTokens ?? null, event.reasoningTokens ?? null, event.durationMs ?? null,
        new Date().toISOString(), event.costUsd == null ? null : "usage.cost", event.error ? redactSecrets(event.error) : null, event.callId);
  };
}

export function qaCostSummary(ownerType: CostOwner, ownerId: string): QaCostSummary {
  const calls = db().prepare("SELECT id,generation_id,cost_nano_usd,check_attempts FROM qa_calls WHERE owner_type=? AND owner_id=? ORDER BY started_at,id").all(ownerType, ownerId) as CallRow[];
  const unique = new Map<string, CallRow>();
  for (const call of calls) {
    const key = call.generation_id || call.id;
    const previous = unique.get(key);
    // A replayed generation ID is one charge, never two charges.
    if (!previous || call.cost_nano_usd != null) unique.set(key, call);
  }
  const entries = [...unique.values()];
  const unresolved = entries.filter((call) => call.cost_nano_usd == null);
  const recoverable = unresolved.filter((call) => call.generation_id);
  const chargedRequestCount = entries.length - unresolved.length;
  const billingState = unresolved.length === 0 ? "verified"
    : activeChecks.has(`${ownerType}:${ownerId}`) || recoverable.some((call) => call.check_attempts < MAX_CHECK_ATTEMPTS)
      ? "updating" : chargedRequestCount > 0 ? "partial" : "unavailable";
  return {
    currency: "USD",
    complete: unresolved.length === 0,
    confirmedUsd: entries.reduce((sum, call) => sum + (call.cost_nano_usd ?? 0), 0) / 1_000_000_000,
    requestCount: calls.length, chargedRequestCount,
    unresolvedRequests: unresolved.length,
    missingGenerationIds: unresolved.filter((call) => !call.generation_id).length,
    billingState,
    canRetry: recoverable.length > 0,
  };
}
/** Metadata-only reconciliation. This never resubmits an image for judgement. */
export async function reconcileQaCosts(ownerType: CostOwner, ownerId: string, retry = false): Promise<QaCostSummary> {
  const key = `${ownerType}:${ownerId}`;
  const existing = activeChecks.get(key);
  if (existing) return existing;
  if (retry) {
    db().prepare(`UPDATE qa_calls SET check_attempts=0, checked_at=NULL WHERE owner_type=? AND owner_id=?
      AND generation_id IS NOT NULL AND cost_nano_usd IS NULL AND check_attempts>=?`)
      .run(ownerType, ownerId, MAX_CHECK_ATTEMPTS);
  }
  const pending = db().prepare(`SELECT generation_id FROM qa_calls WHERE owner_type=? AND owner_id=? AND generation_id IS NOT NULL
    GROUP BY generation_id HAVING MAX(cost_nano_usd) IS NULL AND MAX(check_attempts) < ? AND (MAX(checked_at) IS NULL OR MAX(checked_at) < ?)
    ORDER BY MAX(checked_at) LIMIT 40`)
    .all(ownerType, ownerId, MAX_CHECK_ATTEMPTS, new Date(Date.now() - 5000).toISOString()) as { generation_id: string }[];
  if (pending.length === 0) return qaCostSummary(ownerType, ownerId);
  let index = 0;
  const checking = Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
    while (index < pending.length) {
      const id = pending[index++].generation_id;
      db().prepare("UPDATE qa_calls SET checked_at=?, check_attempts=check_attempts+1 WHERE owner_type=? AND owner_id=? AND generation_id=?")
        .run(new Date().toISOString(), ownerType, ownerId, id);
      try {
        const cost = await openRouterGenerationCharge(id);
        db().prepare("UPDATE qa_calls SET cost_nano_usd=?,cost_source='generation.total_cost' WHERE owner_type=? AND owner_id=? AND generation_id=?")
          .run(nanos(cost), ownerType, ownerId, id);
      } catch { /* Unavailable billing data remains unknown, never zero. */ }
    }
  })).finally(() => activeChecks.delete(key)).then(() => qaCostSummary(ownerType, ownerId));
  activeChecks.set(key, checking);
  return checking;
}
