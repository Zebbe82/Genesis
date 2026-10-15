import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { exiftool } from "exiftool-vendored";
import { parseOrderLocally, constraintSentences } from "../src/lib/brief";
import { buildPlan } from "../src/lib/planner";
import { fitToRatio } from "../src/lib/crop";
import { getBalance, grantCredit, refundCredit, tryDebit } from "../src/lib/credit";
import { previewRatio } from "../src/lib/models";
import { explicitAspectRatio } from "../src/lib/ratios";
import { simulateImage } from "../src/lib/simulate";
import { writeStockMetadata } from "../src/lib/metadata";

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
  assert.notEqual(slot.requestedRatio.toLowerCase(), "auto");
}
assert.equal(explicitAspectRatio("32:9"), "32:9");
assert.throws(() => explicitAspectRatio("auto"));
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

async function main() {
  process.env.LOTTO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lotto-credit-"));
  assert.equal(getBalance(), 0);
  assert.equal(tryDebit(1), false);
  assert.equal(getBalance(), 0);
  assert.equal(grantCredit(2), 2);
  assert.equal(tryDebit(1), true);
  assert.equal(getBalance(), 1);
  refundCredit(1);
  assert.equal(getBalance(), 2);
  assert.equal(tryDebit(1), true);
  assert.equal(tryDebit(1), true);
  assert.equal(tryDebit(1), false);

  const slot = plan.find((item) => item.requestedRatio === "32:9");
  assert.ok(slot);
  const raw = await simulateImage(slot, christmas);
  const fitted = await fitToRatio(raw, "32:9");
  assert.equal(fitted.cropped, true);
  const ratio = fitted.width / fitted.height;
  assert.ok(Math.abs(ratio - 32 / 9) < 0.02, `ratio ${ratio}`);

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
