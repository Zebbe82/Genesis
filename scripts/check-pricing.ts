import assert from "node:assert/strict";
import { CULL_JUDGE_OPTIONS, CULL_JUDGES, MODELS, getModel, judgeMenuLabel, modelMenuLabel } from "../src/lib/models";
import { openRouterPrices, parseImagePrice, parseJudgePrices, PRICE_CACHE_MS } from "../src/lib/openrouter-prices";
import { compareImagePrices, imagePriceGroup, imagePriceText, judgePriceText, priceNumber } from "../src/lib/pricing";

async function main() {
  for (const value of [null, undefined, "", " ", "-1", -1, Infinity, NaN, false, "oops"]) assert.equal(priceNumber(value), null);
  assert.equal(priceNumber("0"), 0); assert.equal(priceNumber("0.0000015"), 0.0000015);
  assert.equal(priceNumber("1.25e-6"), 0.00000125);
  const stamp = "2026-11-16T00:00:00.000Z";
  const judge = parseJudgePrices({ data: [{ id: CULL_JUDGES.carbon.model, pricing: { prompt: "0.00000321", completion: "0.00001654" } }] }, stamp)[CULL_JUDGES.carbon.model];
  assert.equal(judgePriceText(judge), "$3.21/$16.54 per M tokens");
  assert.match(judgeMenuLabel(CULL_JUDGES.carbon, judge), /\$3.21\/\$16.54/);
  assert.match(judgeMenuLabel(CULL_JUDGES.carbon), /price unavailable/);
  assert.equal(Object.keys(parseJudgePrices({ data: [{ id: CULL_JUDGES.carbon.model, pricing: { prompt: "-1", completion: "0" } }] }, stamp)).length, 0);
  const image = (id: string, prices: object[]) => ({ id, endpoints: [{ provider_name: "Test provider", pricing: prices }] });
  const qwen = parseImagePrice(MODELS[1].id, image(MODELS[1].id, [
    { billable: "output_image", unit: "image", cost_usd: 0.01456789, variant: "1k" },
    { billable: "output_image", unit: "image", cost_usd: 0.02345678, variant: "2k" },
  ]), stamp);
  assert.equal(imagePriceText(qwen, "2K"), "$0.02345678/image");
  assert.equal(imagePriceText(qwen, "4K"), "price unavailable");
  assert.equal(imagePriceGroup(qwen, "2K"), "image");
  assert.match(modelMenuLabel(getModel(MODELS[1].id)!, qwen), /\$0.02345678\/image/);
  const token = parseImagePrice(MODELS[0].id, image(MODELS[0].id, [{ billable: "output_image", unit: "token", cost_usd: 0.00003 }]), stamp);
  assert.equal(imagePriceText(token), "$30/M output image tokens");
  assert.equal(imagePriceGroup(token), "token");
  const grok = parseImagePrice(MODELS[3].id, { data: image(MODELS[3].id, [
    { billable: "output_image", unit: "image", cost_usd: 0.04, variant: "low_1k" },
    { billable: "output_image", unit: "image", cost_usd: 0.08, variant: "medium_2k" },
  ]) }, stamp);
  assert.equal(imagePriceText(grok), "$0.04–$0.08/image");
  assert.equal(imagePriceText({ ...qwen, stale: true }, "2K"), "$0.02345678/image · cached");
  assert.throws(() => parseImagePrice(MODELS[1].id, image("wrong/model", []), stamp));
  const models = { [MODELS[1].id]: qwen, [MODELS[0].id]: token };
  assert.ok(compareImagePrices(MODELS[1], MODELS[0], { models, fetchedAt: stamp, error: null }) < 0, "Different billing units must be grouped, not compared as per-image dollars");
  const originalFetch = globalThis.fetch; const originalNow = Date.now;
  const globals = globalThis as unknown as { __genesisPrices?: unknown };
  const previous = globals.__genesisPrices; delete globals.__genesisPrices;
  let now = originalNow(); Date.now = () => now;
  let calls = 0; let rate = 0.000002; let outage = false; let removed = false;
  globalThis.fetch = async (url, init) => {
    calls++; assert.equal(init?.cache, "no-store"); assert.equal(init?.headers && "Authorization" in init.headers, false);
    if (outage) throw new TypeError("Offline");
    const address = String(url);
    if (address.endsWith("/models")) return Response.json({ data: CULL_JUDGE_OPTIONS.filter((item) => !removed || item.model !== CULL_JUDGES.carbon.model).map((item) => ({ id: item.model, pricing: { prompt: String(rate), completion: "0.00001" } })) });
    const model = MODELS.find((model) => address.includes(`/images/models/${model.id}/endpoints`)); assert.ok(model);
    return Response.json(image(model.id, [{ billable: "output_image", unit: model.id === MODELS[0].id ? "token" : "image", cost_usd: 0.02 }]));
  };
  try {
    const [first, concurrent] = await Promise.all([openRouterPrices(), openRouterPrices()]);
    const requestsPerRefresh = MODELS.length + 1;
    assert.equal(calls, requestsPerRefresh); assert.equal(first, concurrent); assert.equal(first.error, null);
    assert.equal(Object.keys(first.models).length, MODELS.length + CULL_JUDGE_OPTIONS.length);
    assert.ok(first.models["microsoft/mai-image-2.7-flash"]);
    await openRouterPrices(true); assert.equal(calls, requestsPerRefresh, "Avoid startup/refresh request storms");
    now += 31_000; rate = 0.000004;
    const updated = await openRouterPrices(true); assert.equal(calls, 2 * requestsPerRefresh);
    assert.match(judgePriceText(updated.models[CULL_JUDGES.carbon.model]), /\$4\//, "Changed API rates must replace the old price");
    now += PRICE_CACHE_MS + 1; outage = true;
    const cached = await openRouterPrices(); assert.ok(cached.error);
    assert.equal(cached.models[CULL_JUDGES.carbon.model].stale, true);
    assert.equal(cached.models[CULL_JUDGES.carbon.model].checkedAt, updated.models[CULL_JUDGES.carbon.model].checkedAt);
    assert.match(judgePriceText(cached.models[CULL_JUDGES.carbon.model]), /cached/);
    now += PRICE_CACHE_MS + 1; outage = false; removed = true;
    const missing = await openRouterPrices(); assert.equal(missing.models[CULL_JUDGES.carbon.model].stale, true);
    assert.equal(missing.models[CULL_JUDGES.astra.model].stale, false);
    delete globals.__genesisPrices; outage = true;
    const empty = await openRouterPrices(); assert.deepEqual(empty.models, {}); assert.ok(empty.error);
    assert.equal(judgePriceText(empty.models[CULL_JUDGES.carbon.model]), "price unavailable");
  } finally { globalThis.fetch = originalFetch; Date.now = originalNow; globals.__genesisPrices = previous; }
  console.log("pricing check ok: API-only rates, units/variants, changing prices, concurrent cache, outages and no invented fallback prices");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
