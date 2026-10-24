/** Shown when the photo has no clear defect. A parser miss uses the same sentence. */
export const CLEAR_KEEP_REASON = "No problem found.";

const PARSER_MISS =
  /verdetto incompleto|cernita non riuscita|risposta senza json|parser error|syntaxerror|unexpected token/i;

export function isParserMiss(reason: string | null | undefined): boolean {
  return PARSER_MISS.test(reason ?? "");
}

/** Customer-facing culling sentence. Parser failures never pass through. */
export function shownCullReason(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (!text || /^(null|undefined)$/i.test(text) || isParserMiss(text)) {
    return CLEAR_KEEP_REASON;
  }
  return text;
}

/** A keep never shows a rejection sentence. Manual keeps say they were kept by hand. */
export function displayedReason(image: {
  verdict: string;
  verdictSource?: string | null;
  reason?: string | null;
}): string {
  if (image.verdict === "pending") return "Judging QA...";
  if (image.verdict === "keep") {
    if (image.verdictSource === "override") return "Kept manually.";
    if (image.verdictSource === "generation") return "Manual review";
    return CLEAR_KEEP_REASON;
  }
  return shownCullReason(image.reason);
}
