/**
 * Guard for the local studio API. The server only listens on 127.0.0.1, but any
 * web page open on the same computer can still send requests to that port. Every
 * /api request must therefore come from the Genesis window (or the desktop shell):
 *   - Host must be this server's own loopback address, which blocks DNS rebinding;
 *   - the per-launch token must match (httpOnly cookie for the window, header for
 *     the desktop process), when the desktop shell provided one;
 *   - writes must be JSON, so a cross-site form or no-cors fetch cannot reach a handler.
 */
export const API_TOKEN_COOKIE = "genesis_api";
export const API_TOKEN_HEADER = "x-genesis-api";

const LOOPBACK = new Set(["127.0.0.1", "localhost"]);
const READS = new Set(["GET", "HEAD"]);

type Env = Record<string, string | undefined>;

function sameSecret(expected: string, supplied: string): boolean {
  if (!expected || expected.length !== supplied.length) return false;
  let diff = 0;
  for (let index = 0; index < expected.length; index++) diff |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  return diff === 0;
}

function cookieValue(header: string | null, name: string): string {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return "";
}

function hostAllowed(host: string | null, port: string | undefined): boolean {
  const match = /^([^:]+):(\d+)$/.exec(host ?? "");
  if (!match || !LOOPBACK.has(match[1].toLowerCase())) return false;
  return !port || match[2] === port;
}

/** A rejection to send back, or null when the request may reach the API route. */
export function localApiRejection(request: Request, env: Env = process.env): Response | null {
  const headers = request.headers;
  if (!hostAllowed(headers.get("host"), env.PORT)) return Response.json({ error: "Open Genesis to use this page." }, { status: 403 });
  const token = env.GENESIS_API_TOKEN ?? "";
  if (token) {
    const supplied = headers.get(API_TOKEN_HEADER) || cookieValue(headers.get("cookie"), API_TOKEN_COOKIE);
    if (!sameSecret(token, supplied)) return Response.json({ error: "Open Genesis to use this page." }, { status: 403 });
  }
  if (!READS.has(request.method.toUpperCase())) {
    const type = headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (type !== "application/json") return Response.json({ error: "Expected JSON." }, { status: 415 });
  }
  return null;
}
