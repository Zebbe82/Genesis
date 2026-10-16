import { SECRET_FIELDS } from "./secret-fields";

/** Strip live secret values from text that might reach a client or a log line. */
export function redactSecrets(message: string): string {
  let out = message;
  for (const field of SECRET_FIELDS) {
    const secret = process.env[field.env]?.trim();
    if (!secret || secret.length < 6) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}
