import sharp from "sharp";
import type { Brief, CullDefect } from "./types";
import { chatText, cullModelId, extractJson, isOpenRouterCreditError } from "./openrouter";
import { CLEAR_KEEP_REASON, isParserMiss } from "./cull-reason";
import { cullChecklistPrompt, cullModuleById, type CullModule } from "./cull-checklist";

export type ReviewResult = {
  verdict: "keep" | "reject";
  reason: string;
  defects: CullDefect[];
};

const KEPT: ReviewResult = { verdict: "keep", reason: CLEAR_KEEP_REASON, defects: [] };

const UNSURE =
  /\b(forse|probabilmente|non sono sicur[oa]|non è chiaro|non e chiaro|incerto|incerta|potrebbe|maybe|unsure|not sure|unclear|possibly|hard to tell)\b/i;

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
  if (/fuori tema|non riguarda|off-theme|unrelated to the theme|not about the theme/.test(text)) {
    return "L'immagine non riguarda il tema richiesto.";
  }
  if (/fuori posto|out of place|surreal|assurd|ombrello da spiaggia|beach umbrella|telescop|non c'entra/.test(text)) {
    return "C'è un oggetto fuori posto nella scena.";
  }
  if (/testa tagliat|testa è tagliata|head is cut|head cut off|cropped head|face is cut|volto tagliat/.test(text)) {
    return "La testa è tagliata dal bordo dell'inquadratura.";
  }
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

function moduleForReason(reason: string): CullModule | undefined {
  const text = reason.toLowerCase();
  if (/fuori tema|non riguarda|off-theme|unrelated/.test(text)) return cullModuleById("tema");
  if (/fuori posto|out of place|surreal|assurd|non c'entra|beach umbrella|telescop/.test(text)) {
    return cullModuleById("coerenza");
  }
  if (/testa tagliat|testa è tagliata|head is cut|head cut off|cropped head|volto tagliat/.test(text)) {
    return cullModuleById("inquadratura");
  }
  if (/bacchetta|\bbaton\b|leggio|music stand|sospes|floating|hover|non appoggia|gallegg/.test(text)) {
    return cullModuleById("sospesi");
  }
  if (/dita|\bdito\b|pollice|fingers?|mano|mani|\bhand/.test(text)) return cullModuleById("anatomia");
  if (/\b(arti|arto|braccio|braccia|gamba|gambe|limbs?|collo)\b/.test(text)) return cullModuleById("anatomia");
  if (/viso|faccia|occhi|denti|orecch|faces?|asymmetr/.test(text)) return cullModuleById("volti");
  if (/zampa|zampe|becco|animale|coda/.test(text)) return cullModuleById("animali");
  if (/forchetta|rebbi|coltello|forbici|pettine|spazzolino/.test(text)) return cullModuleById("utensili");
  if (/piatto|ciotola|bicchiere|tazza|bottiglia|posata/.test(text)) return cullModuleById("stoviglie");
  if (/ombra|rifless|specchio|rifrazione/.test(text)) return cullModuleById("luce");
  if (/cibo|frutta|pesce/.test(text)) return cullModuleById("cibo");
  if (/cucitura|bottone|cerniera|scarpa|cappello|manica/.test(text)) return cullModuleById("abiti");
  if (/porta|finestra|gradin|ringhiera|mensola|piastrel/.test(text)) return cullModuleById("architettura");
  if (/ruota|bicicletta|volante|telaio/.test(text)) return cullModuleById("veicoli");
  if (/testo|scritt|letter|logo|etichett|garbled|watermark|\btext\b/.test(text)) return cullModuleById("testi");
  if (/ingranaggio|simmetr|contorno/.test(text)) return cullModuleById("geometria");
  if (/prospettiva|profondità|profondita/.test(text)) return cullModuleById("prospettiva");
  if (/sciolt|duplicat|texture|fantasma|framment/.test(text)) return cullModuleById("artefatti");
  return undefined;
}

function defectFromReason(reason: string): CullDefect | null {
  const module = moduleForReason(reason);
  if (!module) return null;
  return { id: module.id, title: module.title, reason };
}

function defectsFromRecord(record: Record<string, unknown> | null, fallback: string): CullDefect[] {
  const raw = record?.defects ?? record?.difetti;
  if (!Array.isArray(raw)) return [];
  const found: CullDefect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const fields = item as Record<string, unknown>;
    const id = typeof fields.id === "string" ? fields.id.trim() : "";
    const module = cullModuleById(id);
    if (!module) continue;
    const written = typeof fields.reason === "string" ? fields.reason : fallback;
    if (UNSURE.test(written)) continue;
    const reason = plainItalianReason(written) ?? italianDefect(written) ?? (plainItalianReason(fallback) ? fallback : null);
    if (!reason || isParserMiss(reason)) continue;
    found.push({ id: module.id, title: module.title, reason });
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
  if (UNSURE.test(reason)) return { verdict: "keep", reason: CLEAR_KEEP_REASON };
  const italian = plainItalianReason(reason) ?? italianDefect(reason) ?? italianDefect(fullText);
  if (!italian || isParserMiss(italian)) return null;
  return { verdict: "reject", reason: italian };
}

/**
 * Reads a loose culling answer. Returns null when there is no clear keep
 * and no reject with a plain Italian reason. Parser text is never returned.
 * Doubt is a keep, not a reject.
 */
export function interpretReview(text: string): ReviewResult | null {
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

  const decided = decide(verdict, reason, source);
  if (!decided) return null;
  if (decided.verdict !== "reject") return { ...decided, defects: [] };
  const listed = defectsFromRecord(record, decided.reason);
  const inferred = defectFromReason(decided.reason);
  return { ...decided, defects: listed.length > 0 ? listed : inferred ? [inferred] : [] };
}

/** One model reply. Unreadable text and doubt stay a keep. */
export function settleReview(text: string): ReviewResult {
  const parsed = interpretReview(text);
  if (!parsed || parsed.verdict !== "reject") {
    return parsed?.verdict === "keep" ? { ...parsed, defects: [] } : KEPT;
  }
  return parsed;
}

export async function reviewImage(jpeg: Buffer, brief: Brief): Promise<ReviewResult> {
  const preview = await sharp(jpeg, { failOn: "none" })
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  const model = await cullModelId();

  const user = [
    `Requested theme, Italian: ${brief.themeIt || brief.themeEn}.`,
    `Requested theme, English: ${brief.themeEn || brief.themeIt}.`,
    "Reject the image when it does not depict or relate to that theme.",
    "Reject absurd or out-of-place objects. This is commercial microstock, not surreal art.",
    "Reject a head or face cut off by the frame in a full or medium shot. A deliberate close-up of hands at work may stay.",
    `Border required on all sides: ${brief.frames ? "yes" : "no"}.`,
    `Empty central copyspace required: ${brief.centralCopyspace ? "yes" : "no"}.`,
    `Text allowed: ${brief.noText ? "no" : "yes"}.`,
    "Review the attached image. One look, at this size. If you are not sure, keep it.",
  ].join(" ");

  try {
    const text = await chatText({
      system: cullChecklistPrompt(),
      model,
      temperature: 0,
      maxTokens: 420,
      user: [
        { type: "text", text: user },
        {
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}` },
        },
      ],
    });
    return settleReview(text);
  } catch (error) {
    if (isOpenRouterCreditError(error)) throw error;
    return KEPT;
  }
}
