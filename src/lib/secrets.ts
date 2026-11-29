import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataDir } from "./db";
import { SECRET_FIELDS, type SecretFieldId } from "./secret-fields";

type StoredSecrets = Partial<Record<SecretFieldId, string>> & { photoKeyworderConnectionId?: string };

export type SecretStatus = Record<SecretFieldId, boolean>;

function secretsPath(): string {
  const override = process.env.LOTTO_SECRETS_PATH?.trim();
  if (override) return override;
  return path.join(dataDir(), "secrets.json");
}

function clean(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500 || /[\r\n]/.test(trimmed)) return undefined;
  return trimmed;
}

function readStored(): StoredSecrets {
  try {
    // User credentials are read at runtime and must never be copied into the bundle.
    const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ secretsPath(), "utf8")) as Record<string, unknown>;
    const stored: StoredSecrets = {};
    for (const field of SECRET_FIELDS) {
      const value = clean(parsed[field.id]);
      if (value) stored[field.id] = value;
    }
    if (stored.photokeyworder) stored.photoKeyworderConnectionId = clean(parsed.photoKeyworderConnectionId);
    return stored;
  } catch {
    return {};
  }
}

function applyEnv(stored: StoredSecrets): void {
  if (stored.photoKeyworderConnectionId && !process.env.GENESIS_PK_SOCKET) {
    process.env.GENESIS_PK_CONNECTION_ID = stored.photoKeyworderConnectionId;
  } else {
    delete process.env.GENESIS_PK_CONNECTION_ID;
  }
  const isolated = Boolean(process.env.LOTTO_SECRETS_PATH?.trim());
  for (const field of SECRET_FIELDS) {
    if (field.id === "photokeyworder" && process.env.GENESIS_PK_SOCKET) {
      delete process.env[field.env];
      continue;
    }
    const value = stored[field.id];
    if (value) process.env[field.env] = value;
    else if (isolated) delete process.env[field.env];
  }
}

export function loadSecretsIntoEnv(): void {
  applyEnv(readStored());
}

export function secretStatus(): SecretStatus {
  const stored = readStored();
  const status = {} as SecretStatus;
  for (const field of SECRET_FIELDS) {
    status[field.id] = Boolean(stored[field.id] || process.env[field.env]?.trim());
  }
  return status;
}

function writeStored(secrets: StoredSecrets): void {
  const file = secretsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function clearSecret(id: SecretFieldId): SecretStatus {
  const next: StoredSecrets = { ...readStored() };
  delete next[id];
  if (id === "photokeyworder") delete next.photoKeyworderConnectionId;
  writeStored(next);
  const cleared = SECRET_FIELDS.find((item) => item.id === id);
  if (cleared) delete process.env[cleared.env];
  applyEnv(next);
  const status = {} as SecretStatus;
  for (const field of SECRET_FIELDS) status[field.id] = Boolean(next[field.id]);
  return status;
}

export function saveSecrets(input: Partial<Record<SecretFieldId, unknown>>): SecretStatus {
  const next: StoredSecrets = { ...readStored() };
  for (const field of SECRET_FIELDS) {
    const value = clean(input[field.id]);
    if (value) {
      next[field.id] = value;
      if (field.id === "photokeyworder") next.photoKeyworderConnectionId = randomUUID();
    }
  }
  writeStored(next);
  applyEnv(next);
  const status = {} as SecretStatus;
  for (const field of SECRET_FIELDS) status[field.id] = Boolean(next[field.id]);
  return status;
}
