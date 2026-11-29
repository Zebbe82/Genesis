import http from "node:http";
import { createHash } from "node:crypto";

export type PhotoKeyworderCredential = {
  state: "connected";
  key: string;
  mode: "manual" | "paired";
  userId: number | null;
  email: string | null;
  connectionId?: string;
};

/** Every confirmed link has its own identity, even when the provider reuses a key. */
export function keywordConnectionId(credential: PhotoKeyworderCredential): string {
  return createHash("sha256").update(credential.key).update("\0").update(credential.connectionId ?? "").digest("hex");
}

type PhotoKeyworderSession = PhotoKeyworderCredential | {
  state: "disconnected" | "locked" | "unavailable";
};

export function desktopPhotoKeyworder(): boolean {
  return Boolean(process.env.GENESIS_PK_SOCKET);
}

export async function readPhotoKeyworderSession(): Promise<PhotoKeyworderSession> {
  const socketPath = process.env.GENESIS_PK_SOCKET;
  if (!socketPath) {
    const key = process.env.PHOTOKEYWORDER_API_TOKEN?.trim();
    return key
      ? { state: "connected", key, mode: "manual", userId: null, email: null, connectionId: process.env.GENESIS_PK_CONNECTION_ID }
      : { state: "disconnected" };
  }
  return new Promise((resolve) => {
    const unavailable = { state: "unavailable" } as const;
    const request = http.get({
      socketPath, path: "/session", agent: false,
      headers: { Authorization: `Bearer ${process.env.GENESIS_PK_BROKER_SECRET ?? ""}` },
      signal: AbortSignal.timeout(2000),
    }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(unavailable);
        return;
      }
      response.setEncoding("utf8");
      let body = "";
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("error", () => resolve(unavailable));
      response.on("end", () => {
        try {
          const session = JSON.parse(body) as PhotoKeyworderSession;
          resolve(session.state === "connected" && !session.key ? unavailable : session);
        } catch {
          resolve(unavailable);
        }
      });
    });
    request.on("error", () => resolve(unavailable));
  });
}
