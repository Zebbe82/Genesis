import { labEnabled } from "@/lib/lab-enabled";
import { photoKeyworderAccount, probePhotoKeyworderToken } from "@/lib/photokeyworder";
import { desktopPhotoKeyworder } from "@/lib/photokeyworder-credentials";
import { clearSecret, saveSecrets } from "@/lib/secrets";
import { resumeReconnectedKeywording } from "@/lib/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const refresh = new URL(request.url).searchParams.get("balance") === "1";
  const account = await photoKeyworderAccount(refresh ? "force" : "cached");
  return Response.json({ ...account, developerEdition: labEnabled() }, {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  if (desktopPhotoKeyworder()) {
    if (!fromDesktop(request)) return Response.json({ error: "Connect PhotoKeyworder from Genesis." }, { status: 405 });
    await resumeReconnectedKeywording(true);
    return Response.json({ connected: true });
  }
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!token || token.length > 500 || /[\r\n]/.test(token)) {
    return Response.json(
      { error: "Enter your PhotoKeyworder API key." },
      { status: 400 },
    );
  }
  const rejection = await probePhotoKeyworderToken(token);
  if (rejection) {
    return Response.json({ error: rejection }, { status: 401 });
  }
  saveSecrets({ photokeyworder: token });
  await resumeReconnectedKeywording(true);
  return Response.json({ photokeyworder: true });
}

function fromDesktop(request: Request) {
  const brokerSecret = process.env.GENESIS_PK_BROKER_SECRET;
  return Boolean(brokerSecret && request.headers.get("authorization") === `Bearer ${brokerSecret}`);
}

export function DELETE(request: Request) {
  if (desktopPhotoKeyworder() && !fromDesktop(request)) {
    return Response.json({ error: "Disconnect PhotoKeyworder from Genesis." }, { status: 405 });
  }
  const status = clearSecret("photokeyworder");
  return Response.json({ photokeyworder: status.photokeyworder });
}
