const SECRET_ENV = ["OPENROUTER_API_KEY", "PHOTOKEYWORDER_API_TOKEN"] as const;

/** Strip live secret values from text that might reach a client or a log line. */
export function redactSecrets(message: string): string {
  let out = message;
  for (const name of SECRET_ENV) {
    const secret = process.env[name]?.trim();
    if (!secret || secret.length < 6) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}
