import { briefFromShares, parseOrderLocally } from "@/lib/brief";
import { getBalance } from "@/lib/credit";
import { MAX_TARGET } from "@/lib/models";
import { chatText, extractJson, openRouterConfigured } from "@/lib/openrouter";
import { isRatio } from "@/lib/ratios";
import { redactSecrets } from "@/lib/redact";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SYSTEM = `You convert a microstock image order into JSON.
The user writes in Italian. themeEn must be English, for image prompts.
Return JSON only:
{
  "themeIt": "short Italian theme",
  "themeEn": "short English theme",
  "photoShare": 0.5,
  "illustrationShare": 0.5,
  "ratios": [{"ratio":"3:2","share":0.85}],
  "frames": false,
  "centralCopyspace": false,
  "noText": true,
  "notes": []
}
Rules:
- photoShare + illustrationShare = 1
- ratio shares sum to 1
- keep unusual ratios such as 32:9 and 5:2 exactly
- if the order names no ratio, use 3:2
- "qualche" or "alcuni" is about 15% for that ratio and the rest is 3:2 unless another ratio is named
- "un po' foto e un po' illustrazioni" is half and half
- frames is true for cornice, bordo, frame, border
- centralCopyspace is true for copyspace, spazio centrale, spazio per il testo, centro vuoto
- noText is true unless the order explicitly asks for text inside the image
- notes is a short Italian array, empty if nothing is ambiguous
- use shares, not absolute counts`;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    orderText?: string;
    targetCount?: number;
  } | null;
  const orderText = body?.orderText?.trim() ?? "";
  const targetCount = Number(body?.targetCount);
  if (orderText.length < 3) {
    return Response.json({ error: "Scrivi un ordine più chiaro." }, { status: 400 });
  }
  if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > MAX_TARGET) {
    return Response.json(
      { error: `Il numero di immagini buone deve essere tra 1 e ${MAX_TARGET}.` },
      { status: 400 },
    );
  }

  if (getBalance() < 1 || !openRouterConfigured()) {
    return Response.json({
      brief: parseOrderLocally(orderText, targetCount),
      source: "local",
      warning: null,
    });
  }

  try {
    const text = await chatText({
      system: SYSTEM,
      temperature: 0.2,
      user: `Target good images: ${targetCount}\nOrder:\n${orderText}`,
    });
    const parsed = asRecord(extractJson(text));
    if (!parsed) throw new Error("JSON non valido");
    const ratios = Array.isArray(parsed.ratios) ? parsed.ratios : [];
    const ratioShares = ratios
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item != null)
      .map((item) => ({
        ratio: String(item.ratio ?? ""),
        share: Number(item.share),
      }))
      .filter((item) => isRatio(item.ratio) && Number.isFinite(item.share) && item.share > 0);
    if (ratioShares.length === 0) throw new Error("Nessun formato");
    const photoShare = Number(parsed.photoShare);
    const illustrationShare = Number(parsed.illustrationShare);
    if (!Number.isFinite(photoShare) || !Number.isFinite(illustrationShare)) {
      throw new Error("Mix di stile mancante");
    }
    const brief = briefFromShares(
      {
        themeIt: String(parsed.themeIt ?? ""),
        themeEn: String(parsed.themeEn ?? ""),
        photoShare,
        illustrationShare,
        ratios: ratioShares,
        frames: Boolean(parsed.frames),
        centralCopyspace: Boolean(parsed.centralCopyspace),
        noText: parsed.noText !== false,
        notes: Array.isArray(parsed.notes) ? parsed.notes.map((note) => String(note)) : [],
      },
      targetCount,
    );
    return Response.json({ brief, source: "openrouter", warning: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : "lettura non riuscita";
    console.warn("parse fallback", redactSecrets(message));
    return Response.json({
      brief: parseOrderLocally(orderText, targetCount),
      source: "local",
      warning: "Non sono riuscito a leggere l'ordine dal modello. Ho usato la lettura locale.",
    });
  }
}
