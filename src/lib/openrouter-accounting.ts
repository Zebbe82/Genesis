export type OpenRouterAccountingEvent = {
  callId: string;
  model: string;
  phase: "started" | "settled";
  startedAt: string;
  durationMs?: number;
  generationId?: string | null;
  actualModel?: string | null;
  costUsd?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  reasoningTokens?: number | null;
  error?: string | null;
};
export type AccountingObserver = (event: OpenRouterAccountingEvent) => void;

/** Only the account charge is a cost. Upstream cost must never be added again. */
export function readOpenRouterAccounting(value: unknown, headerId?: string | null) {
  const payload = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const usage = payload.usage && typeof payload.usage === "object" ? payload.usage as Record<string, unknown> : {};
  const details = usage.completion_tokens_details && typeof usage.completion_tokens_details === "object"
    ? usage.completion_tokens_details as Record<string, unknown> : {};
  const number = (input: unknown) => typeof input === "number" && Number.isFinite(input) && input >= 0 ? input : null;
  const generationId = headerId?.trim();
  const bodyId = typeof payload.id === "string" ? payload.id.trim() : "";
  return {
    generationId: generationId && /^gen-[\w-]{1,296}$/.test(generationId) ? generationId
      : bodyId && bodyId.length <= 300 ? bodyId : null,
    actualModel: typeof payload.model === "string" ? payload.model : null,
    costUsd: number(usage.cost), promptTokens: number(usage.prompt_tokens),
    completionTokens: number(usage.completion_tokens), reasoningTokens: number(details.reasoning_tokens),
  };
}
