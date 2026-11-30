import { randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

const webSession = randomBytes(32).toString("hex");

function matchesToken(value: string | undefined, token: string): boolean {
  if (!value || !/^[0-9a-f]{64}$/.test(value)) return false;
  return timingSafeEqual(Buffer.from(value, "hex"), Buffer.from(token, "hex"));
}

export function proxy(request: NextRequest) {
  const host = request.headers.get("host") ?? "";
  const local = /^(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$/.test(host);
  const origin = `http://${host}`;
  const desktopOrigin = process.env.GENESIS_DESKTOP_ORIGIN;
  const desktopToken = process.env.GENESIS_DESKTOP_SESSION;
  const desktop = Boolean(desktopOrigin || desktopToken);
  const site = request.headers.get("sec-fetch-site");
  const sender = request.headers.get("origin");
  const denied = () => NextResponse.json({ error: "Open Genesis on this computer and reload the page." }, {
    status: 403, headers: { "Cache-Control": "no-store" },
  });

  if (!local || (desktop && (origin !== desktopOrigin || !desktopToken || !/^[0-9a-f]{64}$/.test(desktopToken)))) {
    return denied();
  }
  const token = desktopToken ?? webSession;
  const port = host.split(":")[1] ?? "80";
  const cookieName = `genesis-session-${port}`;
  const session = request.cookies.get(cookieName)?.value;
  const api = request.nextUrl.pathname === "/api" || request.nextUrl.pathname.startsWith("/api/");
  if (api) {
    if (sender !== null && sender !== origin) return denied();
    if (site !== null && site !== "same-origin" && site !== "none") return denied();
    // Main-process bridge requests carry their session explicitly and have no browser origin.
    if (desktop && sender === null && site === null &&
        matchesToken(request.headers.get("x-genesis-session") ?? undefined, token)) {
      return NextResponse.next();
    }
    const read = request.method === "GET" || request.method === "HEAD";
    if (!matchesToken(session, token) || (!read && sender !== origin)) return denied();
    return NextResponse.next();
  }

  const response = NextResponse.next();
  // A regular browser can open the standalone studio directly from the address bar.
  // Electron supplies its session before navigation and never issues one over HTTP.
  if (!desktop && request.method === "GET" && (site === "none" || site === "same-origin") &&
      request.headers.get("sec-fetch-mode") === "navigate" && request.headers.get("sec-fetch-dest") === "document" &&
      !matchesToken(session, token)) {
    response.cookies.set(cookieName, token, { httpOnly: true, sameSite: "strict", path: "/api" });
    response.headers.set("Cache-Control", "no-store");
  }
  return response;
}

export const config = {
  matcher: ["/", "/jobs/:path*", "/folder-culling/:path*", "/api/:path*"],
};
