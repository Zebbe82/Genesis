import { CULL_JUDGE_OPTIONS, MODELS } from "./models";
import { PRICE_REFRESH_MS, priceNumber, type ImagePriceLine, type ModelPrice, type PriceCatalog } from "./pricing";
export const PRICE_CACHE_MS = PRICE_REFRESH_MS;
const root = "https://openrouter.ai/api/v1";
type Store = { value?: PriceCatalog; fetched: number; pending?: Promise<PriceCatalog> };
const globalPrices = globalThis as unknown as { __genesisPrices?: Store };
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
async function read(url: string) {
  const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`OpenRouter price catalog HTTP ${response.status}`);
  return record(await response.json());
}
export function parseJudgePrices(payload: unknown, checkedAt: string): Record<string, ModelPrice> {
  const data = record(payload).data;
  if (!Array.isArray(data)) throw new Error("Invalid OpenRouter model catalog");
  const allowed = new Set(CULL_JUDGE_OPTIONS.map((judge) => judge.model));
  return Object.fromEntries(data.flatMap((value) => {
    const item = record(value); const pricing = record(item.pricing);
    if (typeof item.id !== "string" || !allowed.has(item.id)) return [];
    const input = priceNumber(pricing.prompt); const output = priceNumber(pricing.completion);
    if (input == null || output == null) return [];
    return [[item.id, { id: item.id, checkedAt, stale: false, sourceUrl: root + "/models",
      inputPerToken: input, outputPerToken: output, rawPricing: pricing } satisfies ModelPrice]];
  }));
}
export function parseImagePrice(id: string, payload: unknown, checkedAt: string): ModelPrice {
  const body = record(payload); const data = body.endpoints ? body : record(body.data);
  if (data.id !== id || !Array.isArray(data.endpoints)) throw new Error("Invalid OpenRouter image pricing catalog");
  const lines: ImagePriceLine[] = data.endpoints.flatMap((value) => {
    const endpoint = record(value);
    if (!Array.isArray(endpoint.pricing)) return [];
    return endpoint.pricing.flatMap((value) => {
      const line = record(value); const cost = priceNumber(line.cost_usd);
      if (cost == null || typeof line.billable !== "string" || typeof line.unit !== "string") return [];
      return [{ provider: String(endpoint.provider_name ?? endpoint.provider_slug ?? "OpenRouter"),
        billable: line.billable, unit: line.unit, costUsd: cost, variant: typeof line.variant === "string" ? line.variant : null }];
    });
  });
  if (!lines.some((line) => line.billable === "output_image")) throw new Error("Image pricing unavailable");
  return { id, checkedAt, stale: false, sourceUrl: `${root}/images/models/${id}/endpoints`, imageLines: lines };
}
export function openRouterPrices(force = false): Promise<PriceCatalog> {
  const store = globalPrices.__genesisPrices ??= { fetched: 0 };
  if (store.pending) return store.pending;
  if (store.value && Date.now() - store.fetched < (force ? 30_000 : PRICE_CACHE_MS)) return Promise.resolve(store.value);
  store.pending = (async () => {
    const checkedAt = new Date().toISOString();
    const previous = store.value?.models ?? {};
    const models = Object.fromEntries(Object.entries(previous).map(([id, price]) => [id, { ...price, stale: true }]));
    const results = await Promise.allSettled([
      read(root + "/models").then((payload) => Object.assign(models, parseJudgePrices(payload, checkedAt))),
      ...MODELS.map(async (model) => { models[model.id] = parseImagePrice(model.id, await read(`${root}/images/models/${model.id}/endpoints`), checkedAt); }),
    ]);
    const incomplete = results.some((result) => result.status === "rejected") || [...CULL_JUDGE_OPTIONS.map((judge) => judge.model), ...MODELS.map((model) => model.id)].some((id) => !models[id] || models[id].stale);
    store.fetched = Date.now();
    return store.value = { models, fetchedAt: checkedAt, error: incomplete ? "Some OpenRouter prices could not be refreshed. Cached rates retain their original timestamp; missing rates are unavailable." : null };
  })().finally(() => { store.pending = undefined; });
  return store.pending;
}
