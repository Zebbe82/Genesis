import { apportion } from "./apportion";
import { isRatio, normalizeRatio } from "./ratios";
import type { Brief, RatioQuota } from "./types";

const STOP = new Set([
  "immagini",
  "immagine",
  "foto",
  "fotografie",
  "fotografia",
  "illustrazioni",
  "illustrazione",
  "banner",
  "un",
  "una",
  "uno",
  "po",
  "qualche",
  "alcuni",
  "alcune",
  "poche",
  "poco",
  "meta",
  "soprattutto",
  "solo",
  "soltanto",
  "e",
  "ed",
  "con",
  "senza",
  "cornice",
  "frame",
  "bordo",
  "border",
  "copyspace",
  "copy",
  "space",
  "spazio",
  "centrale",
  "vuoto",
  "testo",
  "scritte",
  "scritta",
  "quadrate",
  "quadrati",
  "quadrata",
  "quadrato",
  "verticali",
  "verticale",
  "orizzontali",
  "orizzontale",
  "ritratto",
  "ritratti",
  "per",
  "il",
  "la",
  "lo",
  "i",
  "le",
  "gli",
  "di",
  "del",
  "della",
  "dei",
  "delle",
  "sul",
  "sulla",
  "the",
  "a",
  "of",
  "and",
]);

const THEME_EN: Record<string, string> = {
  natale: "Christmas",
  natalizio: "Christmas",
  natalizia: "Christmas",
  natalizie: "Christmas",
  natalizi: "Christmas",
  estate: "summer",
  estivo: "summer",
  estiva: "summer",
  mare: "the sea",
  spiaggia: "the beach",
  ufficio: "the office",
  famiglia: "family",
  cibo: "food",
  cucina: "the kitchen",
  montagna: "the mountains",
  citta: "the city",
  bambini: "children",
  cane: "a dog",
  gatto: "a cat",
  fiori: "flowers",
  autunno: "autumn",
  inverno: "winter",
  primavera: "spring",
  viaggio: "travel",
  sport: "sport",
  tecnologia: "technology",
  matrimonio: "a wedding",
  halloween: "Halloween",
  pasqua: "Easter",
  caffe: "coffee",
  razzi: "rockets",
  razzo: "a rocket",
  neve: "snow",
  foresta: "a forest",
};

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "");
}

function cleanTheme(raw: string): string {
  const tokens = raw
    .replace(/\d{1,3}\s*:\s*\d{1,3}/g, " ")
    .replace(/\d+/g, " ")
    .split(/[^\p{L}\p{N}'’]+/u)
    .map((token) => token.replace(/^['’]+|['’]+$/g, ""))
    .filter(Boolean)
    .filter((token) => !STOP.has(fold(token)));
  return tokens.join(" ");
}

function extractTheme(text: string): string {
  const pattern = /\b(?:a tema|sul tema di|tema|di)\s+([^,.;]+)/gi;
  const candidates: string[] = [];
  for (const match of text.matchAll(pattern)) {
    candidates.push(match[1] ?? "");
  }
  for (const candidate of candidates) {
    const cleaned = cleanTheme(candidate);
    if (cleaned.length >= 3) return cleaned;
  }
  const fallback = cleanTheme(text);
  return fallback.length >= 3 ? fallback : "soggetto libero";
}

export function themeToEnglish(themeIt: string): string {
  const folded = fold(themeIt);
  if (THEME_EN[folded]) return THEME_EN[folded];
  const tokens = folded.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length === 0) return themeIt;
  const mapped = tokens.map((token) => THEME_EN[token] ?? token);
  if (mapped.some((token, index) => token !== tokens[index])) {
    return mapped.join(" ");
  }
  return themeIt;
}

function quantityFromContext(context: string): number | null {
  const sample = context.toLowerCase();
  if (/(qualche|alcun[aeio]|poch[ei]|un paio)/.test(sample)) return 0.15;
  if (/(metà|meta\b|\bhalf\b)/.test(sample)) return 0.5;
  if (/(soprattutto|la maggior parte|quasi tutt)/.test(sample)) return 0.75;
  if (/(\btutt[ei]\b|\bsolo\b|\bsoltanto\b)/.test(sample)) return 1;
  return null;
}

type RatioHit = {
  ratio: string;
  index: number;
  share: number | null;
};

function collectRatioShares(text: string): { ratio: string; share: number }[] {
  const hits: RatioHit[] = [];
  for (const match of text.matchAll(/(\d{1,3})\s*:\s*(\d{1,3})/g)) {
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width < 1 || height < 1) continue;
    const before = text.slice(Math.max(0, (match.index ?? 0) - 48), match.index ?? 0);
    hits.push({
      ratio: `${width}:${height}`,
      index: match.index ?? 0,
      share: quantityFromContext(before),
    });
  }

  const words: { pattern: RegExp; ratio: string }[] = [
    { pattern: /\bquadrat[oaie]\b/gi, ratio: "1:1" },
    { pattern: /\b(vertical[ei]|ritratt[oi])\b/gi, ratio: "2:3" },
    { pattern: /\b(storie|stories)\b/gi, ratio: "9:16" },
    { pattern: /\borizzontal[ei]\b/gi, ratio: "3:2" },
    { pattern: /\bbanner\b/gi, ratio: "21:9" },
  ];

  for (const word of words) {
    for (const match of text.matchAll(word.pattern)) {
      const nearExplicit = hits.some(
        (hit) => Math.abs(hit.index - (match.index ?? 0)) < 24,
      );
      if (nearExplicit) continue;
      if (hits.some((hit) => hit.ratio === word.ratio)) continue;
      const before = text.slice(Math.max(0, (match.index ?? 0) - 48), match.index ?? 0);
      hits.push({
        ratio: word.ratio,
        index: match.index ?? 0,
        share: quantityFromContext(before),
      });
    }
  }

  if (hits.length === 0) return [{ ratio: "3:2", share: 1 }];

  const items = hits.map((hit) => ({ ratio: hit.ratio, share: hit.share }));
  const known = items.reduce((sum, item) => sum + (item.share ?? 0), 0);
  const unknown = items.filter((item) => item.share == null);

  if (unknown.length > 0) {
    const rest = Math.max(0, 1 - known);
    const each = rest / unknown.length;
    for (const item of unknown) item.share = each;
  } else if (known < 0.999) {
    const rest = 1 - known;
    const landscape = items.find((item) => item.ratio === "3:2");
    if (landscape) landscape.share = (landscape.share ?? 0) + rest;
    else items.push({ ratio: "3:2", share: rest });
  }

  const sum = items.reduce((total, item) => total + (item.share ?? 0), 0);
  if (sum <= 0) {
    return items.map((item) => ({ ratio: item.ratio, share: 1 / items.length }));
  }
  if (Math.abs(sum - 1) > 0.001) {
    for (const item of items) item.share = (item.share ?? 0) / sum;
  }

  const merged = new Map<string, number>();
  for (const item of items) {
    merged.set(item.ratio, (merged.get(item.ratio) ?? 0) + (item.share ?? 0));
  }
  return [...merged.entries()].map(([ratio, share]) => ({ ratio, share }));
}

function styleShares(text: string): { photo: number; illustration: number } {
  const sample = text.toLowerCase();
  const photo = /\b(foto|fotografi)/.test(sample);
  const illustration = /illustraz/.test(sample);
  const mix =
    /un\s+po['’]\s+[\s\S]{0,40}foto[\s\S]{0,40}un\s+po['’]\s+[\s\S]{0,40}illustr/.test(
      sample,
    ) ||
    /un\s+po['’]\s+[\s\S]{0,40}illustr[\s\S]{0,40}un\s+po['’]\s+[\s\S]{0,40}foto/.test(
      sample,
    );

  if (mix) return { photo: 0.5, illustration: 0.5 };
  if (photo && illustration) {
    if (/soprattutto\s+foto|più\s+foto|piu\s+foto/.test(sample)) {
      return { photo: 0.75, illustration: 0.25 };
    }
    if (/soprattutto\s+illustr|più\s+illustr|piu\s+illustr/.test(sample)) {
      return { photo: 0.25, illustration: 0.75 };
    }
    if (/qualche\s+illustr|alcune\s+illustr|poche\s+illustr/.test(sample)) {
      return { photo: 0.85, illustration: 0.15 };
    }
    if (/qualche\s+foto|alcune\s+foto|poche\s+foto/.test(sample)) {
      return { photo: 0.15, illustration: 0.85 };
    }
    return { photo: 0.5, illustration: 0.5 };
  }
  if (illustration) return { photo: 0, illustration: 1 };
  return { photo: 1, illustration: 0 };
}

function mentionedCount(text: string): number | null {
  const match = text.match(/\b(\d+)\s*(immagini|foto|illustrazioni|pezzi)\b/i);
  if (!match) return null;
  const count = Number(match[1]);
  return Number.isFinite(count) ? count : null;
}

export function briefFromShares(
  input: {
    themeIt: string;
    themeEn: string;
    photoShare: number;
    illustrationShare: number;
    ratios: { ratio: string; share: number }[];
    frames: boolean;
    centralCopyspace: boolean;
    noText: boolean;
    notes: string[];
  },
  targetCount: number,
): Brief {
  const [photoCount] = apportion(
    [input.photoShare, input.illustrationShare],
    targetCount,
  );
  const ratioCounts = apportion(
    input.ratios.map((item) => item.share),
    targetCount,
  );
  const ratios: RatioQuota[] = input.ratios
    .map((item, index) => ({
      ratio: normalizeRatio(item.ratio),
      count: ratioCounts[index] ?? 0,
    }))
    .filter((item) => item.count > 0);

  return {
    themeIt: input.themeIt.trim() || "soggetto libero",
    themeEn: input.themeEn.trim() || themeToEnglish(input.themeIt),
    photoCount,
    illustrationCount: targetCount - photoCount,
    ratios,
    frames: input.frames,
    centralCopyspace: input.centralCopyspace,
    noText: input.noText,
    notes: input.notes.filter(Boolean),
  };
}

export function parseOrderLocally(orderText: string, targetCount: number): Brief {
  const text = orderText.trim();
  const themeIt = extractTheme(text);
  const shares = collectRatioShares(text);
  const styles = styleShares(text);
  const frames = /cornice|\bframe\b|\bbordo\b|\bborder\b/i.test(text);
  const centralCopyspace =
    /copyspace|copy\s*space|spazio centrale|spazio per il testo|centro vuoto|spazio vuoto/i.test(
      text,
    );
  const asksForText =
    /con\s+(il\s+|un\s+|una\s+)?(testo|scritta|titolo|lettering)|testo leggibile|con scritte/i.test(
      text,
    );
  const forbidsText =
    /senza testo|niente testo|niente scritte|senza scritte|no text/i.test(text);
  const noText = forbidsText || !asksForText;

  const notes: string[] = [];
  const named = mentionedCount(text);
  if (named != null && named !== targetCount) {
    notes.push(
      `Nel testo compare ${named}, il lotto userà ${targetCount} immagini buone.`,
    );
  }
  if (!/\d{1,3}\s*:\s*\d{1,3}|quadrat|vertical|ritratt|orizzontal|banner|storie|stories/i.test(text)) {
    notes.push("Nessun formato indicato: uso 3:2.");
  }

  return briefFromShares(
    {
      themeIt,
      themeEn: themeToEnglish(themeIt),
      photoShare: styles.photo,
      illustrationShare: styles.illustration,
      ratios: shares,
      frames,
      centralCopyspace,
      noText,
      notes,
    },
    targetCount,
  );
}

export function scaleBrief(brief: Brief, targetCount: number): Brief {
  const [photoCount] = apportion(
    [brief.photoCount, brief.illustrationCount],
    targetCount,
  );
  const counts = apportion(
    brief.ratios.map((item) => item.count),
    targetCount,
  );
  return {
    ...brief,
    photoCount,
    illustrationCount: targetCount - photoCount,
    ratios: brief.ratios
      .map((item, index) => ({ ...item, count: counts[index] ?? 0 }))
      .filter((item) => item.count > 0),
  };
}

export function briefIssues(brief: Brief, targetCount: number): string[] {
  const issues: string[] = [];
  if (!brief.themeIt.trim()) issues.push("The theme is missing.");
  if (brief.photoCount + brief.illustrationCount !== targetCount) {
    issues.push(
      `Photo and illustration counts add up to ${brief.photoCount + brief.illustrationCount}, but the target is ${targetCount}.`,
    );
  }
  if (brief.photoCount < 0 || brief.illustrationCount < 0) {
    issues.push("Style counts cannot be negative.");
  }
  const ratioSum = brief.ratios.reduce((sum, item) => sum + item.count, 0);
  if (ratioSum !== targetCount) {
    issues.push(`Aspect ratios add up to ${ratioSum}, but the target is ${targetCount}.`);
  }
  if (brief.ratios.length === 0) issues.push("At least one aspect ratio is required.");
  for (const item of brief.ratios) {
    if (!isRatio(item.ratio)) issues.push(`Invalid aspect ratio: ${item.ratio}`);
    if (item.count < 0) issues.push("An aspect-ratio count is negative.");
  }
  return issues;
}

export function constraintSentences(brief: Brief, crop: boolean, requested: string): string {
  const lines = [
    "Correct anatomy only: natural faces, the right number of limbs, five fingers on each visible hand, no extra or missing limbs, no fused body parts, no incoherent or melted objects.",
  ];
  if (brief.noText) {
    lines.push(
      "No text, letters, numbers, logos, watermarks, signage, or garbled writing anywhere in the image.",
    );
  } else {
    lines.push(
      "Render only the text the order asked for, spelled correctly. Do not add extra or garbled text.",
    );
  }
  if (brief.frames) {
    lines.push(
      "Include a complete decorative border on all four sides, with extra outer margin so a center crop cannot cut the frame off.",
    );
  }
  if (brief.centralCopyspace) {
    lines.push(
      "Leave the central third empty and quiet for later copy: no subject, face, object, or busy pattern in the middle. Keep interest toward the edges.",
    );
  }
  if (!brief.frames && !brief.centralCopyspace) {
    lines.push(
      "Full-bleed composition with no decorative frame, no border, and no letterboxing.",
    );
  }
  if (crop) {
    lines.push(
      `The file will be center-cropped to ${requested}. Keep every important edge, border, and subject inset with generous margin so the crop does not eat a frame or a subject.`,
    );
  }
  return lines.join(" ");
}
