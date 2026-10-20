import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db";
import { SECRET_FIELDS, type SecretFieldId } from "./secret-fields";

type StoredSecrets = Partial<Record<SecretFieldId, string>>;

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
    const parsed = JSON.parse(fs.readFileSync(secretsPath(), "utf8")) as Record<string, unknown>;
    const stored: StoredSecrets = {};
    for (const field of SECRET_FIELDS) {
      const value = clean(parsed[field.id]);
      if (value) stored[field.id] = value;
    }
    return stored;
  } catch {
    return {};
  }
}

function applyEnv(stored: StoredSecrets): void {
  const isolated = Boolean(process.env.LOTTO_SECRETS_PATH?.trim());
  for (const field of SECRET_FIELDS) {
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

export function clearSecret(id: SecretFieldId): SecretStatus {
  const next: StoredSecrets = { ...readStored() };
  delete next[id];
  const file = secretsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows does not honor POSIX modes.
  }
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
    if (value) next[field.id] = value;
  }
  const file = secretsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows does not honor POSIX modes.
  }
  applyEnv(next);
  const status = {} as SecretStatus;
  for (const field of SECRET_FIELDS) status[field.id] = Boolean(next[field.id]);
  return status;
}
