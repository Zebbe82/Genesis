import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { exiftool } from "exiftool-vendored";
import { parseOrderLocally, constraintSentences } from "../src/lib/brief";
import { buildPlan } from "../src/lib/planner";
import { fitToRatio } from "../src/lib/crop";
import { createJob, getImageRow, getJobRow, insertImage, saveImageAgency } from "../src/lib/db";
import { imageProvider, imageProviders } from "../src/lib/providers";
import { generationTier, getModel, previewRatio } from "../src/lib/models";
import { openRouterAuthFailure, outputResolution } from "../src/lib/openrouter";
import { photoKeyworderAuthFailure } from "../src/lib/photokeyworder";
import { generationBlocker, keywordBlocker } from "../src/lib/preflight";
import { redactSecrets } from "../src/lib/redact";
import { saveSecrets, secretStatus } from "../src/lib/secrets";
import { clampLongSide, explicitAspectRatio } from "../src/lib/ratios";
import { simulateImage } from "../src/lib/simulate";
import { writeStockMetadata } from "../src/lib/metadata";
import {
  DOWNLOAD_NEEDS_UPSCALE,
  agencyZipPath,
  keptAreUpscaled,
} from "../src/lib/delivery";
import {
  VULKAN_MISSING,
  describeUpscaleExit,
  findVulkanDll,
  modelFolderName,
  upscaleArgs,
  windowsVulkanDirs,
} from "../src/lib/upscale";

function sum(values: number[]): number {
  return values.reduce((left, right) => left + right, 0);
}

const christmas = parseOrderLocally(
  "100 immagini di Natale, un po' foto e un po' illustrazioni, qualche banner 32:9",
  100,
);
assert.equal(christmas.themeIt.toLowerCase(), "natale");
assert.equal(christmas.themeEn, "Christmas");
assert.equal(christmas.photoCount, 50);
assert.equal(christmas.illustrationCount, 50);
assert.equal(sum(christmas.ratios.map((item) => item.count)), 100);
const banner = christmas.ratios.find((item) => item.ratio === "32:9");
const landscape = christmas.ratios.find((item) => item.ratio === "3:2");
assert.ok(banner && banner.count >= 10 && banner.count <= 20, JSON.stringify(christmas.ratios));
assert.ok(landscape && landscape.count === 100 - banner.count);
assert.equal(christmas.frames, false);
assert.equal(christmas.noText, true);

const coffee = parseOrderLocally(
  "20 foto quadrate di caffè, cornice e copyspace centrale, senza testo",
  20,
);
assert.equal(coffee.photoCount, 20);
assert.equal(coffee.illustrationCount, 0);
assert.deepEqual(coffee.ratios, [{ ratio: "1:1", count: 20 }]);
assert.equal(coffee.frames, true);
assert.equal(coffee.centralCopyspace, true);
assert.equal(coffee.noText, true);
assert.match(coffee.themeEn.toLowerCase(), /coffee/);

const rockets = parseOrderLocally("12 illustrazioni 16:9 di razzi", 12);
assert.equal(rockets.illustrationCount, 12);
assert.deepEqual(rockets.ratios, [{ ratio: "16:9", count: 12 }]);
assert.match(rockets.themeEn.toLowerCase(), /rocket/);

const wide = previewRatio("openai/gpt-image-2.5-sunburst", "32:9");
assert.equal(wide.generated, "21:9");
assert.equal(wide.far, true);
assert.equal(wide.crop, true);
const fiveTwo = previewRatio("black-forest-labs/flux-3-image", "5:2");
assert.equal(fiveTwo.generated, "21:9");
assert.equal(fiveTwo.far, false);
const square = previewRatio("recraft/recraft-v4.1-pro", "1:1");
assert.equal(square.crop, false);

const plan = buildPlan({
  brief: christmas,
  modelId: "black-forest-labs/flux-3-image",
  safetyCap: 24,
});
assert.equal(plan.length, 24);
assert.equal(plan.filter((slot) => slot.style === "photo").length, 12);
const prompts = new Set(plan.map((slot) => slot.prompt));
assert.equal(prompts.size, 24);
for (const slot of plan) {
  assert.match(slot.prompt, /Correct anatomy only/);
  assert.match(slot.prompt, /No text, letters/);
  assert.equal(explicitAspectRatio(slot.requestedRatio), slot.requestedRatio);
  assert.equal(explicitAspectRatio(slot.generateRatio), slot.generateRatio);
  assert.notEqual(slot.requestedRatio.toLowerCase(), "auto");
  assert.notEqual(slot.generateRatio.toLowerCase(), "auto");
}
assert.equal(explicitAspectRatio("32:9"), "32:9");
assert.throws(() => explicitAspectRatio("auto"));
assert.equal(clampLongSide(900), 1200);
assert.equal(clampLongSide(1400), 1400);
assert.equal(clampLongSide(2000), 1500);
assert.equal(clampLongSide(Number.NaN), 1200);
assert.equal(generationTier(getModel("black-forest-labs/flux-3-image")), "1.5K");
assert.notEqual(generationTier(getModel("black-forest-labs/flux-3-image")), "2K");
assert.equal(outputResolution("1.5K"), "1.5K");
assert.throws(() => outputResolution("2K"));
assert.throws(() => outputResolution("4K"));
assert.match(openRouterAuthFailure(401, "User not found.") ?? "", /rifiutato la chiave/);
assert.equal(openRouterAuthFailure(200, ""), null);
assert.match(photoKeyworderAuthFailure(401, "Invalid API key.") ?? "", /rifiutato il token/);
assert.equal(photoKeyworderAuthFailure(400, "Either url or data is required."), null);
assert.throws(() => explicitAspectRatio("Auto"));
assert.throws(() => explicitAspectRatio(""));
const framed = constraintSentences(
  { ...coffee, noText: true },
  true,
  "32:9",
);
assert.match(framed, /border on all four sides/);
assert.match(framed, /central third empty/);
assert.match(framed, /center-cropped to 32:9/);

const upscaleCommand = upscaleArgs(
  "/tmp/input.png",
  "/tmp/output.png",
  "/opt/Genesis/models",
);
assert.deepEqual(upscaleCommand, [
  "-i",
  "/tmp/input.png",
  "-o",
  "/tmp/output.png",
  "-z",
  "4",
  "-m",
  "/opt/Genesis/models",
  "-n",
  "4xNomos8kSC",
]);
assert.equal(upscaleCommand.includes("-s"), false);
assert.equal(modelFolderName("C:\\Genesis\\resources\\upscaler\\models"), "models");
assert.throws(() => upscaleArgs("/tmp/input.png", "/tmp/output.png", "C:\\Genesis\\weights"));
assert.equal(describeUpscaleExit(0, ""), null);
assert.equal(describeUpscaleExit(-1073741515, ""), VULKAN_MISSING);
assert.equal(describeUpscaleExit(3221225781, "module"), VULKAN_MISSING);
assert.equal(
  describeUpscaleExit(1, "The code execution cannot proceed because vulkan-1.dll was not found."),
  VULKAN_MISSING,
);
assert.match(VULKAN_MISSING, /non è il file per l'agenzia/);
const otherFailure = describeUpscaleExit(2, "vkAllocateMemory failed");
assert.match(otherFailure ?? "", /non è il file per l'agenzia/);
assert.equal((otherFailure ?? "").includes("vulkan-1.dll"), false);
assert.equal(
  findVulkanDll(["C:/Windows/System32"], (file) => file.replace(/\\/g, "/").endsWith("System32/vulkan-1.dll")),
  true,
);
assert.equal(findVulkanDll(["C:/Windows/System32"], () => false), false);
const vulkanDirs = windowsVulkanDirs({
  SystemRoot: "C:\\Windows",
  PATH: "C:\\Vulkan\\Bin;C:\\Other",
} as unknown as NodeJS.ProcessEnv);
assert.equal(vulkanDirs.some((dir) => dir.includes("System32")), true);
assert.equal(keptAreUpscaled([{ verdict: "keep", agencyReady: false }]), false);
assert.equal(
  keptAreUpscaled([
    { verdict: "keep", agencyReady: true },
    { verdict: "reject", agencyReady: false },
  ]),
  true,
);
assert.equal(agencyZipPath("jobs/a/img-agency.jpg"), "jobs/a/img-agency.jpg");
assert.throws(() => agencyZipPath(null), new RegExp(DOWNLOAD_NEEDS_UPSCALE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lotto-secrets-"));
  process.env.LOTTO_DATA_DIR = dir;
  process.env.LOTTO_SECRETS_PATH = path.join(dir, "secrets.json");
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.PHOTOKEYWORDER_API_TOKEN;

  assert.equal(imageProviders().length, 1);
  assert.equal(imageProviders()[0]?.id, "openrouter");
  assert.equal(imageProviders()[0]?.secretField, "openrouter");
  assert.equal(imageProviders()[0]?.models.length, 3);
  await assert.rejects(() =>
    imageProvider().generate({
      modelId: "black-forest-labs/flux-3-image",
      prompt: "a quiet market stall",
      aspectRatio: "auto",
    }),
  );

  const status = saveSecrets({
    openrouter: "sk-or-test-secret",
    photokeyworder: "pk-test-secret",
  });
  assert.equal(status.openrouter, true);
  assert.equal(status.photokeyworder, true);
  assert.equal(secretStatus().openrouter, true);
  assert.equal(process.env.OPENROUTER_API_KEY, "sk-or-test-secret");
  const redacted = redactSecrets("failed sk-or-test-secret and pk-test-secret");
  assert.equal(redacted.includes("sk-or-test-secret"), false);
  assert.equal(redacted.includes("pk-test-secret"), false);
  const storedSecrets = fs.readFileSync(process.env.LOTTO_SECRETS_PATH, "utf8");
  assert.match(storedSecrets, /sk-or-test-secret/);
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.PHOTOKEYWORDER_API_TOKEN;
  assert.equal(
    generationBlocker("black-forest-labs/flux-3-image"),
    "Manca la chiave OpenRouter. Serve per generare le immagini.",
  );
  assert.equal(
    await keywordBlocker(1),
    "Manca il token PhotoKeyworder. Senza keywording il lotto non parte.",
  );

  const jobId = "job-long-side";
  createJob({
    id: jobId,
    orderText: "100 immagini di Natale",
    targetCount: 100,
    brief: christmas,
    modelId: "black-forest-labs/flux-3-image",
    autoKeyword: true,
    safetyCap: 3,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1400,
  });
  assert.equal(getJobRow(jobId)?.long_side, 1400);
  const imageId = "img-agency";
  insertImage({
    id: imageId,
    jobId,
    slotIndex: 0,
    prompt: "a quiet market stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: "jobs/job-long-side/img-agency.jpg",
    verdict: "keep",
    verdictSource: "qa",
    reason: "ok",
  });
  assert.equal(getImageRow(imageId)?.agency_rel ?? null, null);
  saveImageAgency(imageId, "jobs/job-long-side/img-agency-agency.jpg");
  assert.equal(getImageRow(imageId)?.agency_rel, "jobs/job-long-side/img-agency-agency.jpg");

  const slot = plan.find((item) => item.requestedRatio === "32:9");
  assert.ok(slot);
  const raw = await simulateImage(slot, christmas);
  const fitted = await fitToRatio(raw, "32:9", 1400);
  assert.equal(fitted.cropped, true);
  const ratio = fitted.width / fitted.height;
  assert.ok(Math.abs(ratio - 32 / 9) < 0.02, `ratio ${ratio}`);
  assert.equal(Math.max(fitted.width, fitted.height), 1400);
  assert.ok(Math.max(fitted.width, fitted.height) <= 1500);

  const file = path.join(os.tmpdir(), `lotto-meta-${Date.now()}.jpg`);
  fs.writeFileSync(file, fitted.jpeg);
  await writeStockMetadata(file, {
    title: "Christmas market stall at dusk",
    description: "A quiet Christmas market stall on a snowy street at dusk.",
    keywords: ["Christmas market", "snow", "dusk", "stall"],
  });
  const tags = await exiftool.read(file);
  const keywords = tags.Keywords ?? tags.Subject;
  const keywordText = Array.isArray(keywords) ? keywords.join(", ") : String(keywords ?? "");
  assert.match(String(tags.Title ?? tags.ObjectName ?? ""), /Christmas market/);
  assert.match(String(tags.Description ?? tags.ImageDescription ?? ""), /snowy street/);
  assert.match(keywordText, /Christmas market/);
  assert.match(keywordText, /stall/);
  fs.unlinkSync(file);

  await exiftool.end();
  console.log("check ok", {
    christmas: christmas.ratios,
    crop: { width: fitted.width, height: fitted.height },
    keywords: keywordText,
  });
}

void main();
