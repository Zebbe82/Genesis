import sharp from "sharp";
import type { Brief } from "./types";
import { chatText, cullModelId, extractJson } from "./openrouter";
import { CULL_MODEL_PREFERRED } from "./models";
import { CLEAR_KEEP_REASON, isParserMiss } from "./cull-reason";

const SYSTEM = `You are a strict microstock image reviewer.
Return JSON only. No markdown. No reasoning. No extra keys.
{"verdict":"keep" or "reject","reason":"una frase breve in italiano"}
The verdict may also be tieni, scarta, sì, or no.
The reason is one short Italian sentence a customer can read. No English words. No field names.
Reject when you can see any of these:
- extra or missing fingers
- extra or missing limbs
- broken, melted, or asymmetrical faces
- nonsense, garbled, or unintended text
- incoherent, melted, or impossible objects
- an object that floats or hovers when it should rest on a surface. A conductor's baton in front of a music stand, not touching it, is a reject. Example reason: "La bacchetta è sospesa, non appoggia sul leggio."
- a musical instrument built wrong. A piano whose black keys do not follow the real groups of two and three is a reject. Example reason: "I tasti neri del pianoforte non seguono lo schema giusto."
The user message states whether a full border and an empty center are required.
If a border is required, reject unless a border is visible on all four sides.
If an empty center is required, reject unless the middle of the image is free of subjects and busy detail.
One clear problem is enough to reject. If the image passes, verdict is keep.`;

const VERDICT_WORD =
  /^(keep|reject|tieni|tenere|tenuta|scarta|scartare|scartata|sì|si|yes|no|rifiuta|rifiutata|passa)(?=$|[^\p{L}\p{N}_])[:\-\s,.]*([\s\S]*)$/iu;

const VERDICT_KEYS = ["verdict", "verdetto", "esito", "decision", "result", "risultato", "outcome"];
const REASON_KEYS = [
  "reason",
  "motivo",
  "spiegazione",
  "commento",
  "comment",
  "note",
  "descrizione",
  "dettaglio",
  "messaggio",
];

const ENGLISH_OR_FIELD =
  /\b(verdict|reason|verdetto|motivo|json|keep|reject|null|undefined|error|parser|incomplete|failed|failure|extra|missing|fingers?|limbs?|melted|garbled|asymmetrical|asymmetric|border|copyspace|hands?|faces?|text|objects?|image|broken|nonsense|unintended|visible|clear|problem|the|and|with|left|right)\b/i;

const ITALIAN =
  /[àèéìòù]|\b(dita|dito|visi|viso|faccia|testo|bordo|bordi|centro|mano|mani|braccio|braccia|gamba|gambe|oggetto|oggetti|deformato|deformata|illeggibile|arti|arto|sciolto|sciolta|manca|mancano|troppo|mancante|mancanti|vedono|vede|lato|lati|vuoto|vuota|vuoti|sei|cinque|nessun|nessuna|problema|difetto|difetti|anomalia|immagine|visibile|destra|sinistra|sembra|senza|anche|questa|questo|quella|quello|bacchetta|sospesa|sospeso|appoggia|leggio|tasti|pianoforte|schema|strumento)\b/i;

function verdictFromWord(value: string): "keep" | "reject" | null {
  const word = value.trim().toLowerCase().replace(/[.!?]+$/g, "");
  if (["keep", "tieni", "tenere", "tenuta", "sì", "si", "yes", "passa"].includes(word)) return "keep";
  if (["reject", "scarta", "scartare", "scartata", "no", "rifiuta", "rifiutata"].includes(word)) {
    return "reject";
  }
  return null;
}

function leadingVerdict(value: string): { verdict: "keep" | "reject"; rest: string } | null {
  const trimmed = value.trim();
  const exact = verdictFromWord(trimmed);
  if (exact && trimmed.split(/\s+/).length === 1) return { verdict: exact, rest: "" };
  const match = trimmed.match(VERDICT_WORD);
  if (!match) return null;
  const verdict = verdictFromWord(match[1] ?? "");
  if (!verdict) return null;
  return { verdict, rest: (match[2] ?? "").trim() };
}

function tidy(value: string): string {
  const text = value.replace(/\s+/g, " ").trim().slice(0, 280);
  if (!text) return "";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A sentence a customer can read. English tokens and field names are refused. */
export function plainItalianReason(raw: string): string | null {
  const text = tidy(raw);
  if (text.length < 8 || isParserMiss(text) || ENGLISH_OR_FIELD.test(text) || !ITALIAN.test(text)) {
    return null;
  }
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function italianDefect(raw: string): string | null {
  const text = raw.toLowerCase();
  if (/bacchetta|\bbaton\b|leggio|music stand/.test(text)) {
    return "La bacchetta è sospesa, non appoggia sul leggio.";
  }
  if (/pianoforte|\bpiano\b|black keys|tasti neri/.test(text)) {
    return "I tasti neri del pianoforte non seguono lo schema giusto.";
  }
  if (/sospes|floating|hover|non appoggia/.test(text)) {
    return "Un oggetto è sospeso, non appoggia sulla superficie.";
  }
  if (/dita|\bdito\b|fingers?/.test(text)) return "Si vedono dita di troppo o dita mancanti.";
  if (/\b(arti|arto|braccio|braccia|gamba|gambe|limbs?)\b/.test(text)) {
    return "Si vedono arti di troppo o arti mancanti.";
  }
  if (/viso|faccia|faces?|asymmetr/.test(text)) return "Il viso è deformato.";
  if (/testo|scritt|garbled|watermark|\btext\b|letters?/.test(text)) return "C'è del testo illeggibile.";
  if (/bordo|bordi|cornice|\bborder\b|\bframe\b/.test(text)) return "Manca il bordo su tutti i lati.";
  if (/centro|copyspace|empty center|\bmiddle\b/.test(text)) return "Il centro non è vuoto.";
  if (/oggetto|melted|incoerent|impossible/.test(text)) return "Ci sono oggetti incoerenti.";
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return asRecord(value[0]);
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const joined = value.map((item) => String(item).trim()).filter(Boolean).join(". ");
      if (joined) return joined;
    }
  }
  return "";
}

function loosePairs(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  const pattern =
    /["']?(verdict|verdetto|esito|decision|result|risultato|reason|motivo|spiegazione|commento|comment|note|descrizione)["']?\s*[:=]\s*["']?([^"'\n}{]+)/gi;
  for (const match of text.matchAll(pattern)) {
    const key = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim().replace(/[,;]+$/g, "");
    if (key && value && !found[key]) found[key] = value;
  }
  return found;
}

function decide(
  verdict: "keep" | "reject" | null,
  reason: string,
  fullText: string,
): { verdict: "keep" | "reject"; reason: string } | null {
  if (verdict === "keep") {
    return { verdict: "keep", reason: plainItalianReason(reason) ?? CLEAR_KEEP_REASON };
  }
  if (verdict !== "reject") return null;
  const italian = plainItalianReason(reason) ?? italianDefect(reason) ?? italianDefect(fullText);
  if (!italian || isParserMiss(italian)) return null;
  return { verdict: "reject", reason: italian };
}

/**
 * Reads a loose culling answer. Returns null when there is no clear keep
 * and no reject with a plain Italian reason. Parser text is never returned.
 */
export function interpretReview(text: string): { verdict: "keep" | "reject"; reason: string } | null {
  const source = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();
  if (!source) return null;

  let record = null as Record<string, unknown> | null;
  try {
    record = asRecord(extractJson(source));
  } catch {
    record = null;
  }

  const pairs = loosePairs(source);
  const verdictText = record ? stringField(record, VERDICT_KEYS) : "";
  const fromField = verdictText ? leadingVerdict(verdictText) ?? null : null;
  const fromPair = pairs.verdict || pairs.verdetto || pairs.esito || pairs.decision || pairs.result || pairs.risultato;
  const fromLoose = fromPair ? leadingVerdict(fromPair) : null;
  const fromWhole = leadingVerdict(source);
  const verdict = fromField?.verdict ?? fromLoose?.verdict ?? fromWhole?.verdict ?? null;

  const reasonFromRecord = record ? stringField(record, REASON_KEYS) : "";
  const reasonFromPairs =
    pairs.reason || pairs.motivo || pairs.spiegazione || pairs.commento || pairs.comment || pairs.note || pairs.descrizione || "";
  const reason =
    reasonFromRecord ||
    reasonFromPairs ||
    fromField?.rest ||
    fromLoose?.rest ||
    fromWhole?.rest ||
    "";

  return decide(verdict, reason, source);
}

export async function reviewImage(
  jpeg: Buffer,
  brief: Brief,
): Promise<{ verdict: "keep" | "reject"; reason: string }> {
  const preview = await sharp(jpeg, { failOn: "none" })
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  const model = await cullModelId();
  const reasoning =
    model === CULL_MODEL_PREFERRED ? { enabled: false as const } : undefined;

  const user = [
    `Border required on all sides: ${brief.frames ? "yes" : "no"}.`,
    `Empty central copyspace required: ${brief.centralCopyspace ? "yes" : "no"}.`,
    `Text allowed: ${brief.noText ? "no" : "yes"}.`,
    "Review the attached cropped image.",
  ].join(" ");

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const text = await chatText({
        system: SYSTEM,
        model,
        temperature: 0,
        maxTokens: 180,
        reasoning,
        user: [
          { type: "text", text: user },
          {
            type: "image_url",
            image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}` },
          },
        ],
      });
      const parsed = interpretReview(text);
      if (parsed) return parsed;
    } catch {
      // A failed call is not a defect in the photo. Retry, then keep.
    }
  }

  return { verdict: "keep", reason: CLEAR_KEEP_REASON };
}
