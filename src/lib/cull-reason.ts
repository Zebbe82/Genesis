/** Shown only after a successful quality check. */
export const CLEAR_KEEP_REASON = "No problem found.";
export const QA_ERROR_REASON = "Automatic quality check unavailable. This image has not been judged.";
export const QA_DOUBT_REASON = "Automatic inspection could not confirm that this image is free of visible defects.";
export const QA_INVALID_REASON = "Quality check failed: incomplete or invalid model response.";
export const QA_TIMEOUT_REASON = "Quality check timed out before returning a valid verdict.";

const PARSER_MISS =
  /verdetto incompleto|cernita non riuscita|risposta senza json|parser error|syntaxerror|unexpected token/i;

export function isParserMiss(reason: string | null | undefined): boolean {
  return PARSER_MISS.test(reason ?? "");
}

export function isUnjudgedReason(reason: string | null | undefined): boolean {
  return reason === QA_DOUBT_REASON || isParserMiss(reason) || /quality check (?:unavailable|timed out|failed)|automatic quality check unavailable|stopped before QA completed/i.test(reason ?? "");
}

export function imageJudgeLabel(image: { verdict: string; verdictSource?: string | null; reason?: string | null }): string {
  if (image.verdict === "pending") return "Judging QA...";
  if ((image.verdictSource === "qa" && image.verdict === "error") || isUnjudgedReason(image.reason)) return "Not judged";
  if (image.verdict === "keep" && (image.verdictSource === "generation" || image.reason === "Manual review")) return "Not judged · Manual mode";
  return image.verdict === "keep" ? image.verdictSource === "override" ? "Kept manually" : "Kept" : image.verdict === "reject" ? "Rejected" : "Error";
}

/** Customer-facing culling sentence. Parser failures never pass through. */
export function shownCullReason(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (isParserMiss(text)) return QA_ERROR_REASON;
  if (!text || /^(null|undefined)$/i.test(text)) {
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
  if (image.verdict === "error" && image.verdictSource === "qa") {
    return image.reason?.trim() && !isParserMiss(image.reason) && !/review this image manually/i.test(image.reason)
      ? image.reason.trim() : QA_ERROR_REASON;
  }
  if (image.verdict === "keep") {
    if (image.verdictSource === "override") return "Kept manually.";
    if (image.verdictSource === "generation" || image.reason === "Manual review") return "AI judge disabled. This image has not been judged.";
    return CLEAR_KEEP_REASON;
  }
  return shownCullReason(image.reason);
}
