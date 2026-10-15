import { getDb } from "./db";

const ACCOUNT_ID = "server";

function ensureAccount(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS account (
      id TEXT PRIMARY KEY,
      balance INTEGER NOT NULL
    );
    INSERT INTO account (id, balance)
      SELECT 'server', 0
      WHERE NOT EXISTS (SELECT 1 FROM account WHERE id = 'server');
  `);
}

export const CREDIT_REQUIRED =
  "Credito esaurito. Senza credito sul server non si genera, non si fa la cernita e non si manda nulla a PhotoKeyworder.";

function assertCost(cost: number): void {
  if (!Number.isInteger(cost) || cost < 1 || cost > 100) {
    throw new Error("Costo credito non valido");
  }
}

export function getBalance(): number {
  ensureAccount();
  const row = getDb()
    .prepare("SELECT balance FROM account WHERE id = ?")
    .get(ACCOUNT_ID) as { balance: number } | undefined;
  return row?.balance ?? 0;
}

/** Take credits before a paid provider call. False when the balance is too low. */
export function tryDebit(cost = 1): boolean {
  assertCost(cost);
  ensureAccount();
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db
      .prepare(
        "UPDATE account SET balance = balance - ? WHERE id = ? AND balance >= ?",
      )
      .run(cost, ACCOUNT_ID, cost);
    if (result.changes !== 1) {
      db.exec("ROLLBACK");
      return false;
    }
    db.exec("COMMIT");
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Give back a debit when the provider call failed before it could spend usage. */
export function refundCredit(cost = 1): void {
  assertCost(cost);
  ensureAccount();
  getDb()
    .prepare("UPDATE account SET balance = balance + ? WHERE id = ?")
    .run(cost, ACCOUNT_ID);
}

/** Server operator only. There is no HTTP route for this. */
export function grantCredit(amount: number): number {
  if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) {
    throw new Error("Importo credito non valido");
  }
  ensureAccount();
  const db = getDb();
  db.prepare("UPDATE account SET balance = balance + ? WHERE id = ?").run(
    amount,
    ACCOUNT_ID,
  );
  return getBalance();
}
