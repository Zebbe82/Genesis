import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import sharp from "sharp";
import { POST, GET } from "../src/app/api/jobs/route";
import { GET as readSample } from "../src/app/api/jobs/[id]/route";
import { batchWorkInProgress } from "../src/lib/runner";
import { DEFAULT_MODEL_ID, MIDJOURNEY_MODEL_ID } from "../src/lib/models";
import { imageProvider } from "../src/lib/providers";
import { getJobRow, listImages } from "../src/lib/db";
import { CUSTOM_THEME, stockBrief } from "../src/lib/themes";

async function main() {
  process.env.LOTTO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-dev-sample-"));
  process.env.OPENROUTER_API_KEY = "local-test";
  delete process.env.PHOTOKEYWORDER_API_TOKEN;
  delete process.env.LOTTO_MJ_BRIDGE;
  delete process.env.LOTTO_MJ_BRIDGE_TOKEN;
  const unexpected: string[] = [];
  globalThis.fetch = async (input) => {
    if (String(input) === "https://openrouter.ai/api/v1/key") return Response.json({ data: {} });
    unexpected.push(String(input));
    throw new Error("Unexpected network call during sample generation.");
  };
  const bytes = await sharp({ create: { width: 96, height: 64, channels: 3, background: "blue" } }).jpeg().toBuffer();
  const openrouter = imageProvider("openrouter");
  let imagesCreated = 0;
  openrouter.configured = () => true;
  openrouter.generate = async () => { imagesCreated++; return bytes; };
  const mj = imageProvider("midjourney");
  let mjJobs = 0;
  mj.configured = () => true;
  mj.generateSeries = async () => { mjJobs++; return [bytes, bytes, bytes, bytes]; };
  const url = "http://localhost/api/jobs";
  const subject = "A single blue mug";
  const targetCount = 5;
  const brief = stockBrief({ themeIt: CUSTOM_THEME, customPrompt: subject, targetCount, ratio: "3:2" });
  const submit = (modelId: string) => POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderText: subject, labSample: true, modelId, brief, targetCount, variety: 0, lanes: 5, upscaleEnabled: true, cullingMode: "auto", midjourney: { maxKeep: 1 } }) }));
  delete process.env.GENESIS_ADMIN_LAB;
  assert.equal((await submit(DEFAULT_MODEL_ID)).status, 400);
  process.env.GENESIS_ADMIN_LAB = "1";
  for (const model of [DEFAULT_MODEL_ID, MIDJOURNEY_MODEL_ID]) {
    const response = await submit(model);
    const payload = await response.json();
    assert.equal(response.status, 201, JSON.stringify(payload));
    const id = String(payload.id);
    const deadline = Date.now() + 15_000;
    while (batchWorkInProgress(id) && Date.now() < deadline) await wait(15);
    const row = getJobRow(id)!;
    assert.equal(row.status, "done", String(row.error));
    assert.equal(row.lab_sample, 1);
    assert.equal(row.kept_count, targetCount);
    assert.equal(row.auto_keyword, 0);
    assert.equal(row.output_folder, null);
    assert.equal(row.upscale_enabled, 0);
    const stored = listImages(id).filter(image => image.verdict === "keep");
    assert.equal(stored.length, targetCount);
    assert.ok(stored.every(image => image.verdictSource === "generation" && !image.exportPath));
    const ctx = { params: Promise.resolve({ id }) };
    assert.equal((await readSample(new Request(url + "/" + id), ctx)).status, 200);
    assert.ok((await GET().json()).jobs.some((job: {id: string}) => job.id === id));
    delete process.env.GENESIS_ADMIN_LAB;
    assert.equal((await readSample(new Request(url + "/" + id), ctx)).status, 404);
    assert.equal((await GET().json()).jobs.length, 0);
    process.env.GENESIS_ADMIN_LAB = "1";
  }
  assert.equal(imagesCreated, targetCount);
  assert.equal(mjJobs, 2, "Two grids cover five sample images, even when all variants are identical.");
  assert.deepEqual(unexpected, []);
  console.log("Developer sample generation passed for OpenRouter and Midjourney.");
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
