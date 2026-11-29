import { NextResponse, type NextRequest } from "next/server";
import { localApiRejection } from "@/lib/local-api";

export function proxy(request: NextRequest) {
  return localApiRejection(request) ?? NextResponse.next();
}

export const config = {
  matcher: "/api/:path*",
};
