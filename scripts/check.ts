import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { exiftool } from "exiftool-vendored";
import { parseOrderLocally, constraintSentences } from "../src/lib/brief";
import { conceptFromKey, conceptKey, conceptOf, conceptsConflict } from "../src/lib/concepts";
import { batchDiagnostics } from "../src/lib/diagnostics";
import { batchProgress, emptyBatchMessage } from "../src/lib/pipeline";
import { buildPlan, localAxes, promptForKeptCount } from "../src/lib/planner";
import { engineFileRel, fitToRatio } from "../src/lib/crop";
import { CULL_MODULES, cullChecklistPrompt } from "../src/lib/cull-checklist";
import { CLEAR_KEEP_REASON, QA_DOUBT_REASON, QA_ERROR_REASON, QA_INVALID_REASON, QA_TIMEOUT_REASON, displayedReason, imageJudgeLabel, shownCullReason } from "../src/lib/cull-reason";
import { createJob, getDb, getImageRow, getJobRow, listJobSummaries, setGenerationActivity, healParserMisses, insertImage, listPendingMidjourneyJobs, rememberMidjourneyJob, saveImageAgency, saveImageKeywords, settlePendingVerdict, toJobView, updateJob } from "../src/lib/db";
import { imageProvider, imageProviders } from "../src/lib/providers";
import type { JobView } from "../src/lib/types";
import {
  DEFAULT_MIDJOURNEY_SETTINGS,
  MJ_DEFAULT_JOBS,
  MJ_DEFAULT_MAX_KEEP,
  MJ_DEFAULT_VARIETY,
  MJ_DEFAULT_VERSION,
  MJ_IMAGES_PER_JOB,
  MJ_NOT_CONNECTED,
  MJ_SESSION_EXPIRED,
  MJ_VERIFICATION_REQUIRED,
  MJ_STYLIZE,
  accompanyMidjourneyPrompt,
  driveMidjourneyJobs,
  midjourneyAttemptBudget,
  normalizeMidjourneySettings,
  requestMidjourneyImages,
  MidjourneyJobError,
  selectSeriesKeeps,
} from "../src/lib/midjourney";
import {
  ACTIVE_CULL_JUDGE,
  CULL_JUDGES,
  getCullJudge,
  resolveCullJudgeId,
  judgeMenuLabel,
  CULL_MODEL_FALLBACKS,
  CULL_MODEL_PREFERRED,
  MAX_TARGET,
  attemptBudget,
  cullChainFor,
  cullModelLabel,
  DEFAULT_MODEL_ID,
  MIDJOURNEY_MODEL_ID,
  MODELS,
  formatUsd,
  getModel,
  modelMenuLabel,
  previewRatio,
  resolveModelId,
} from "../src/lib/models";
import {
  OPENROUTER_CREDIT_MESSAGE,
  TEMPORARY_PROVIDER_MESSAGE,
  imageRetryDelayMs,
  providerBackoffMs,
  openRouterAuthFailure,
  generateImage,
  openRouterCreditMessage,
} from "../src/lib/openrouter";
import {
  PHOTOKEYWORDER_CREDIT_MESSAGE,
  PHOTOKEYWORDER_INVALID_KEY,
  PK_RETRY_DELAYS_MS,
  compoundKeywordsValue,
  photoKeyworderAuthFailure,
  shapeKeywords,
} from "../src/lib/photokeyworder";
import { holisticInspectorPrompt, inspectorUserText, interpretReview, juryVerdict, needsPeopleConfirmation, parseCompactReview, QA_ATTEMPT_MS, QA_DETAIL_TOKENS, QA_FIRST_TOKENS, QualityCheckError, qaEdge, readRankScore, resolveNoPeopleConfirmation, reviewImage, settleReview } from "../src/lib/qa";
import { beginUpscale, currentUpscale, endUpscale } from "../src/lib/upscale-progress";
import { generationBlocker, keywordBlocker } from "../src/lib/preflight";
import { DEFAULT_KEYWORDING_OPTIONS } from "../src/lib/keywording-options";
import { redactSecrets } from "../src/lib/redact";
import { clearSecret, saveSecrets, secretStatus } from "../src/lib/secrets";
import { clampLongSide, imageLongSide, explicitAspectRatio } from "../src/lib/ratios";
import {
  PK_CONCURRENCY,
  PROMPT_REJECT_LIMIT,
  UPSCALE_LANES,
  USER_STOP_MESSAGE,
  clampGenerationLanes,
  conceptCursor,
  generationWidth,
  launchWidth,
  nextUpscaleLanes,
  waveSize,
  selectGenerationSlots,
  QA_CONCURRENCY,
  STOPPED_QA_REASON,
  JUDGING_REASON,
  requestStop,
  applyImageOverride,
  kickJob,
  batchWorkInProgress,
  resumeBatch,
  syncKeptExports,
} from "../src/lib/runner";
import {
  agencyExportName,
  publishAgencyJpeg,
  readLocalSettings,
  updateLocalSettings,
} from "../src/lib/settings";
import { appendBatchLog, batchLogName, downloadableLog } from "../src/lib/batch-log";
import { publishPreview, replacePreview } from "../src/lib/preview-files";
import { simulateImage } from "../src/lib/simulate";
import { ILLUSTRATION_LOCK, parseCreative, stripPhotoLanguage } from "../src/lib/creative";
import { depictsPeople, peopleAutoFraming, peopleFramingDecks, peopleVariationGuidance, scenePeopleFraming } from "../src/lib/people-variety";
import { backgroundClause, backgroundRules, canIsolateScene, parseBackground, resolveBackground } from "../src/lib/background";
import { christmasExamples, clearSceneMemory, DIRECT_VARIETY, dropSemanticDuplicates, SCENE_DEDUP_MODELS, SCENE_MEMORY_PER_THEME, interleaveScenes, planThemeScenes, rememberedScenes, rememberScenes, SCENE_WRITER_MODELS, scenePlannerSystem, sceneTemperature, shouldPlanFreshScenes, usesExactPrompt } from "../src/lib/scene-plan";
import { SIMILAR_THRESHOLD, visualPrint, visualSimilarity } from "../src/lib/series-similarity";
import { DESTINATION_REQUIRED } from "../src/lib/user-messages";
import { categorySubject, coreSubject, CUSTOM_THEME, lottoSubject, stockBrief, STOCK_THEMES, themeChoices, wantsIllustration } from "../src/lib/themes";
import { assembleThemeScenes, enforceSubject, includeSanta, sceneFitsTheme, scenesForTheme, twistShare } from "../src/lib/theme-scenes";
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
  isGpuMemoryFailure,
  modelFolderName,
  prepareUpscaleInput,
  upscaleArgs,
  windowsVulkanDirs,
} from "../src/lib/upscale";
import { exportSizeHint, upscaleMode, upscalePlan } from "../src/lib/export-resolution";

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
const fiveTwo = previewRatio("openai/gpt-image-2.5-sunburst", "5:2");
assert.equal(fiveTwo.generated, "21:9");
assert.equal(fiveTwo.far, false);
const square = previewRatio("qwen/qwen-image-3", "1:1");
assert.equal(square.crop, false);
const qwenWide = previewRatio("qwen/qwen-image-2.1-turbo", "21:9");
assert.equal(qwenWide.generated, "2:1");

const plan = buildPlan({
  brief: christmas,
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 24,
});
assert.equal(plan.length, 24);
assert.equal(plan.filter((slot) => slot.style === "photo").length, 12);
const prompts = new Set(plan.map((slot) => slot.prompt));
assert.equal(prompts.size, 24);
for (const slot of plan) {
  assert.equal(/Natural anatomy|coherent objects|No text, logos/.test(slot.prompt), false);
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
assert.equal(imageLongSide(0), 0);
assert.equal(imageLongSide(1400), 1400);
assert.equal(imageLongSide(-1), 1200);
const customerEnglish = /\b(extra|missing|fingers?|hands?|verdict|reason|json|incomplete|failed|error|border|text|face)\b/i;
const keptClean = interpretReview('{"verdict":"keep","reason":"Nessun problema visibile."}');
assert.equal(keptClean?.verdict, "keep");
assert.equal(customerEnglish.test(keptClean?.reason ?? ""), false);
const keptWord = interpretReview("tieni");
assert.equal(keptWord?.verdict, "keep");
assert.equal(keptWord?.reason, CLEAR_KEEP_REASON);
assert.equal(interpretReview("sì")?.verdict, "keep");
assert.equal(interpretReview("scarta"), null);
assert.equal(interpretReview('{"verdict":"reject","reason":""}'), null);
assert.equal(
  interpretReview('{"verdict":"reject","reason":"Cernita non riuscita: Verdetto incompleto"}'),
  null,
);
const fingers = interpretReview('{"verdict":"reject","reason":"extra fingers on the left hand"}');
assert.equal(fingers?.verdict, "reject");
assert.equal(fingers?.reason, "Extra fingers on the left hand.");
const loose = interpretReview('{"verdetto":"scarta","motivo":"La mano ha sei dita."}');
assert.equal(loose?.verdict, "reject");
assert.equal(loose?.reason, "There are extra or missing fingers.");
const prose = interpretReview("No. Manca il bordo sul lato sinistro.");
assert.equal(prose?.verdict, "reject");
assert.equal(prose?.reason, "The border is missing on one or more sides.");
const messy = interpretReview("verdetto: scarta\nmotivo: Il viso è deformato.");
assert.equal(messy?.verdict, "reject");
assert.equal(messy?.reason, "The face is distorted.");
assert.equal(interpretReview("non capisco questa risposta"), null);
assert.equal(
  shownCullReason("Cernita non riuscita: Verdetto incompleto"),
  QA_ERROR_REASON,
);
assert.equal(shownCullReason("There are extra or missing fingers."), "There are extra or missing fingers.");
const baton = "The baton is floating and does not rest on the music stand.";
const batonReview = interpretReview(
  '{"verdict":"reject","reason":"La bacchetta è sospesa, non appoggia sul leggio."}',
);
assert.equal(batonReview?.verdict, "reject");
assert.equal(batonReview?.reason, baton);
assert.equal(batonReview?.defects[0]?.id, "sospesi");
assert.equal(batonReview?.defects[0]?.reason, baton);
assert.equal(/verdetto incompleto|cernita non riuscita/i.test(batonReview?.reason ?? ""), false);
const unsureBaton = interpretReview(
  '{"verdict":"reject","reason":"forse la bacchetta è sospesa, non appoggia sul leggio."}',
);
assert.equal(unsureBaton?.verdict, "keep");
assert.equal(unsureBaton?.reason, CLEAR_KEEP_REASON);
assert.equal(unsureBaton?.defects.length, 0);
assert.throws(() => settleReview("non capisco questa risposta"), QualityCheckError);
assert.throws(() => settleReview('{"verdict":"keep","reason":"parser error"}'), QualityCheckError);
const checklistPrompt = cullChecklistPrompt();
assert.equal(CULL_MODULES.length, 18);
for (const cullModule of CULL_MODULES) {
  assert.equal(checklistPrompt.includes(cullModule.title), true);
  assert.equal(checklistPrompt.includes(cullModule.body), true);
}
assert.equal(/\bverifica\b/i.test(checklistPrompt), false);
assert.equal(checklistPrompt.includes("Do not penalize surrealism"), false);
assert.equal(checklistPrompt.includes("off the requested theme"), true);
assert.equal(checklistPrompt.includes("beach umbrella"), true);
const offTheme = interpretReview(
  '{"verdict":"reject","reason":"The image is off-theme and not about the theme"}',
);
assert.equal(offTheme?.verdict, "reject");
assert.equal(offTheme?.reason, "The image is off-theme and not about the theme.");
assert.equal(offTheme?.defects[0]?.id, "tema");
const misplaced = interpretReview(
  '{"verdict":"reject","reason":"A beach umbrella is out of place on the dining table"}',
);
assert.equal(misplaced?.verdict, "reject");
assert.match(misplaced?.reason ?? "", /out of place/);
assert.equal(misplaced?.defects[0]?.id, "coerenza");
const croppedHead = interpretReview(
  '{"verdict":"reject","reason":"The head is cut off by the top edge in a medium shot"}',
);
assert.equal(croppedHead?.verdict, "reject");
assert.match(croppedHead?.reason ?? "", /head is cut off/);
assert.equal(croppedHead?.defects[0]?.id, "inquadratura");
const batonEnglish = interpretReview(
  '{"verdict":"reject","reason":"the conductor baton is floating in front of the music stand"}',
);
assert.equal(batonEnglish?.verdict, "reject");
assert.equal(batonEnglish?.reason, "The conductor baton is floating in front of the music stand.");
const piano = interpretReview(
  '{"verdict":"reject","reason":"the piano black keys do not follow the real pattern"}',
);
assert.equal(piano?.verdict, "reject");
assert.equal(piano?.reason, "The piano black keys do not follow the real pattern.");
const argonSentence = "The dropper bottle hangs in mid-air while the hand holds only the cap.";
const argonKept = interpretReview(
  `{"scene_inventory":"Fingers show through the yellow glass and the bottle looks floating.","physical_and_anatomical_check":"The bottle is floating with no support.","keep":false,"defect":"floating","reason":"${argonSentence}"}`,
);
assert.equal(argonKept?.verdict, "reject");
assert.equal(argonKept?.reason, argonSentence);
assert.equal(argonKept?.reason.includes("extra or missing fingers"), false);
assert.equal(argonKept?.reason.includes("does not rest on the surface"), false);
assert.equal(engineFileRel("jobs/a/img.jpg"), "jobs/a/img-engine.jpg");
assert.equal(engineFileRel("jobs/a/img-agency.jpg").includes("4x"), false);
assert.equal(currentUpscale("upscale-bar"), null);
beginUpscale("upscale-bar", 2, 5);
assert.deepEqual(currentUpscale("upscale-bar"), { done: 2, total: 5 });
beginUpscale("upscale-bar", 0, 0);
assert.deepEqual(currentUpscale("upscale-bar"), { done: 2, total: 5 });
endUpscale("upscale-bar");
assert.equal(currentUpscale("upscale-bar"), null);
assert.equal(/verdetto incompleto|cernita non riuscita/i.test(CLEAR_KEEP_REASON), false);

assert.equal(DEFAULT_MODEL_ID, "qwen/qwen-image-2.1-turbo");
assert.equal(resolveModelId("black-forest-labs/flux-3-image"), DEFAULT_MODEL_ID);
assert.equal(resolveModelId(DEFAULT_MODEL_ID), DEFAULT_MODEL_ID);
assert.equal(compoundKeywordsValue(false), "0");
assert.equal(compoundKeywordsValue(true), "1");
assert.equal(themeChoices()[0]?.it, "Custom Theme / Prompt");
const themeLabels = themeChoices().slice(1).map((theme) => theme.it);
assert.deepEqual(themeLabels, [...themeLabels].sort((left, right) => left.localeCompare(right, "en")));
assert.equal(lottoSubject("Christmas", "ignored"), "Christmas");
assert.equal(lottoSubject(CUSTOM_THEME, "  market at dusk  "), "market at dusk");
assert.equal(/mi servono/i.test(lottoSubject("Christmas", "")), false);
assert.equal(/mi servono/i.test(stockBrief({
  themeIt: CUSTOM_THEME,
  customPrompt: "un mercato al tramonto",
  targetCount: 5,
  ratio: "3:2",
  illustration: false,
}).themeIt), false);
const formed = stockBrief({
  themeIt: "Christmas",
  customPrompt: "",
  targetCount: 25,
  ratio: "3:2",
  illustration: false,
});
assert.equal(formed.photoCount, 25);
assert.equal(formed.illustrationCount, 0);
assert.deepEqual(formed.ratios, [{ ratio: "3:2", count: 25 }]);
const hero = localAxes("Christmas").subjects[0] ?? "";
const similarBrief = {
  themeIt: "Natale",
  themeEn: "Christmas",
  photoCount: 4,
  illustrationCount: 0,
  ratios: [{ ratio: "3:2", count: 4 }],
  frames: false,
  centralCopyspace: false,
  noText: true,
  notes: [],
};
const classicSlots = buildPlan({
  brief: similarBrief,
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 4,
  variety: 0,
});
assert.equal(classicSlots.length, 4);
assert.equal(new Set(classicSlots.map((slot) => slot.prompt)).size, 4);
for (const slot of classicSlots) {
  assert.match(slot.prompt, /Christmas/);
  assert.equal(/\b(suitcase|ferry|attic|workshop)\b/i.test(slot.prompt), false);
}
const spreadPlan = buildPlan({
  brief: { ...similarBrief, photoCount: 8, ratios: [{ ratio: "3:2", count: 8 }] },
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 8,
  variety: 1,
});
assert.ok(spreadPlan.some((slot) => !slot.prompt.includes(hero)));
assert.equal(plan.some((slot) => /different camera distance/i.test(slot.prompt)), false);
assert.equal(spreadPlan.some((slot) => /different camera distance/i.test(slot.prompt)), false);
assert.equal(conceptsConflict(conceptOf(""), conceptOf(""), 1), true);
for (let index = 1; index < spreadPlan.length; index += 1) {
  const currentKey = spreadPlan[index]?.conceptKey ?? "";
  assert.equal(currentKey.length > 0, true);
  const current = conceptFromKey(currentKey);
  for (const previous of spreadPlan.slice(0, index)) {
    assert.equal(conceptsConflict(conceptFromKey(previous.conceptKey ?? ""), current, 1), false);
  }
}
const pourConcept = conceptOf("milk poured into a cup of coffee");
const sidePour = conceptOf("cream cascading into a latte from the left");
const anotherCup = conceptOf("another cup of coffee");
const breadConcept = conceptOf("a baker scoring a loaf of bread");
assert.equal(conceptsConflict(pourConcept, sidePour, 1), true);
assert.equal(conceptsConflict(pourConcept, anotherCup, 1), true);
assert.equal(conceptsConflict(pourConcept, breadConcept, 1), false);
assert.equal(conceptsConflict(pourConcept, sidePour, 0), false);
assert.equal(
  conceptsConflict(
    conceptOf("a decorated Christmas tree in a living room", ["Christmas"]),
    conceptOf("Christmas gifts under a tree", ["Christmas"]),
    1,
  ),
  false,
);
const christmasScenes = scenesForTheme("Christmas");
assert.deepEqual(christmasScenes.filter((item) => !sceneFitsTheme(item.scene, "Christmas")), []);
assert.equal(christmasScenes.length >= 28, true);
for (const item of christmasScenes) {
  assert.match(item.scene, /Christmas/);
  assert.equal(/\b(violin|umbrella|telescope|hammer|suitcase|apron)\b/i.test(item.scene), false);
}
assert.equal(/gingerbread cookies baking|wreath on a front door|snowy cabin exterior/i.test(christmasScenes.map((item) => item.scene).join("\n")), false);
const dogScenes = scenesForTheme("a dog");
assert.equal(dogScenes.length >= 25, true);
for (const item of dogScenes) assert.match(item.scene, /a dog/);
assert.equal(wantsIllustration("Christmas", ""), false);
assert.equal(wantsIllustration("Illustrations & Vectors", ""), true);
const lockedPlan = buildPlan({
  brief: {
    themeIt: "Christmas",
    themeEn: "Christmas",
    photoCount: 2,
    illustrationCount: 0,
    ratios: [{ ratio: "3:2", count: 2 }],
    frames: false,
    centralCopyspace: false,
    noText: true,
    notes: [],
  },
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 2,
  variety: 1,
  creative: {
    visualStyle: "render3d",
    lighting: "golden",
    framing: "flatlay",
    people: "none",
    copySpace: "side",
  },
});
for (const slot of lockedPlan) {
  assert.equal(slot.style, "render3d");
  assert.match(slot.prompt, /3D stylized studio render/);
  assert.equal(/NOT a real-world photograph/.test(slot.prompt), false);
  assert.match(slot.prompt, /top-down composition/);
  assert.equal(/\bCamera:/.test(slot.prompt), false);
  assert.equal(/\b(golden hour|window light|DSLR|shallow depth of field)\b/i.test(slot.prompt), false);
  assert.match(slot.prompt, /Objects and spaces only/);
  assert.match(slot.prompt, /copy space/i);
  assert.equal(/\b(child|children|person|people|family)\b/i.test(slot.prompt), false);
}
assert.equal(wantsIllustration(CUSTOM_THEME, "un'illustrazione di un gatto"), true);
const progressJob: JobView = {
    id: "progress",
    orderText: "Christmas",
    targetCount: 6,
    brief: {
      themeIt: "Christmas",
      themeEn: "Christmas",
      photoCount: 6,
      illustrationCount: 0,
      ratios: [{ ratio: "3:2", count: 6 }],
      frames: false,
      centralCopyspace: false,
      noText: true,
      notes: [],
    },
    modelId: DEFAULT_MODEL_ID,
    modelName: "FLUX 3 Klein",
    autoKeyword: true,
    safetyCap: 18,
    status: "done",
    keptCount: 6,
    attemptCount: 6,
    error: null,
    keywordStatus: "running",
    keywordError: null,
    keywordCredits: null,
    simulation: false,
    longSide: 1500,
    visualStyle: "photo",
    lighting: "auto",
    framing: "auto",
    people: "auto",
    copySpace: "auto",
    outputFolder: "D:\\Stock\\Christmas",
    upscaleEnabled: true,
    cullingMode: "auto",
    pipelineStage: "export",
    createdAt: "",
    updatedAt: "",
    upscale: { done: 1, total: 6 },
    images: Array.from({ length: 6 }, (_, index) => ({
      id: `p${index}`,
      slotIndex: index,
      prompt: "Christmas",
      style: "photo" as const,
      requestedRatio: "3:2",
      generateRatio: "3:2",
      cropped: false,
      verdict: "keep" as const,
      verdictSource: "qa" as const,
      reason: "No problem found.",
      cullDefects: [],
      title: index < 3 ? "Title" : null,
      description: null,
      keywords: index < 3 ? ["christmas"] : null,
      agencyReady: index < 2,
      exportPath: index < 2 ? `D:/Stock/Christmas/p${index}.jpg` : null,
      upscaleStatus: index < 2 ? "done" as const : null,
    })),
  };
const progress = batchProgress(progressJob, null);
assert.equal(progress.stages[0]?.detail, "6 / 6 kept — Done");
assert.equal(progress.stages[1]?.detail, "Keywording image 4 of 6...");
assert.equal(progress.stages[2]?.detail, "Upscaling image 2 of 6...");
assert.equal(progress.stages[3]?.detail, "2 / 6 saved to D:\\Stock\\Christmas");
assert.equal(progress.percent, 54);
assert.equal(progress.stepTitle, "Step 2/3: Bulk Keywording (10x)");
assert.equal(progress.complete, false);
const deliveredJob: JobView = {
  ...progressJob,
  pipelineStage: "done",
  keywordStatus: "done",
  upscale: null,
  images: progressJob.images.map((image) => ({ ...image, title: "Title", keywords: ["christmas"], agencyReady: true, exportPath: `D:/Stock/Christmas/${image.id}.jpg`, upscaleStatus: "done" })),
};
assert.equal(batchProgress(deliveredJob, null).percent, 100);
assert.equal(batchProgress(deliveredJob, null).complete, true);
assert.equal(batchProgress({ ...deliveredJob, upscaleEnabled: false }, null).complete, true);
for (const incomplete of [
  { ...deliveredJob, status: "running" as const },
  { ...deliveredJob, status: "stopped" as const },
  { ...deliveredJob, status: "failed" as const },
  { ...deliveredJob, pipelineStage: "export" as const },
  { ...deliveredJob, pipelineStage: "generate" as const, cullingMode: "manual" as const },
  { ...deliveredJob, keywordStatus: "running" as const },
  { ...deliveredJob, keywordError: "Credits exhausted" },
  { ...deliveredJob, upscale: { done: 6, total: 6 } },
  { ...deliveredJob, images: deliveredJob.images.map((image, index) => index === 0 ? { ...image, agencyReady: false } : image) },
  { ...deliveredJob, images: [...deliveredJob.images, { ...deliveredJob.images[0], id: "pending", verdict: "pending" as const }] },
]) {
  assert.equal(batchProgress(incomplete, null).complete, false);
}
// Native previews never advance final-export counters, even while generation is running.
const generatingPreviews: JobView = {
  ...progressJob, status: "running", pipelineStage: "generate", keywordStatus: "off", upscale: null,
  images: progressJob.images.map((image) => ({ ...image, title: null, keywords: null, agencyReady: false, exportPath: null, upscaleStatus: null, previewPath: `D:/Stock/${image.id}.jpg` })),
};
assert.equal(batchProgress(generatingPreviews, null).percent, 25);
assert.equal(batchProgress(generatingPreviews, null).stages[2].state, "wait");
assert.equal(batchProgress(generatingPreviews, null).stages[3].state, "wait");
assert.match(batchProgress(generatingPreviews, null).stages[3].detail, /^0 \/ 6 saved/);
assert.equal(batchProgress({ ...generatingPreviews, status: "done", cullingMode: "manual" }, null).percent, 25);
assert.equal(imageJudgeLabel({ verdict: "keep", verdictSource: "generation", reason: "Manual review" }), "Not judged · Manual mode");
assert.equal(imageJudgeLabel({ verdict: "keep", verdictSource: "qa", reason: "Manual review" }), "Not judged · Manual mode");
assert.equal(imageJudgeLabel({ verdict: "error", verdictSource: "qa", reason: QA_TIMEOUT_REASON }), "Not judged");
assert.equal(imageJudgeLabel({ verdict: "keep", verdictSource: "qa", reason: QA_ERROR_REASON }), "Not judged");
assert.equal(imageJudgeLabel({ verdict: "keep", verdictSource: "qa", reason: CLEAR_KEEP_REASON }), "Kept");
assert.equal(imageJudgeLabel({ verdict: "keep", verdictSource: "override" }), "Kept manually");
assert.equal(parseCompactReview(JSON.stringify({ decision: "keep", defect: "none", reason: QA_ERROR_REASON })), null);
assert.equal(parseCompactReview(JSON.stringify({ decision: "keep", verdict: "reject", defect: "none", reason: CLEAR_KEEP_REASON }))?.decision, "review");

const emptyMjJob = { ...progressJob, modelId: MIDJOURNEY_MODEL_ID, status: "running" as const, images: [] };
assert.match(emptyBatchMessage({ ...emptyMjJob, generationActivity: "downloading" }), /MJ has completed a job/);
assert.match(emptyBatchMessage({ ...emptyMjJob, generationActivity: "saving" }), /files received/);
assert.match(emptyBatchMessage({ ...emptyMjJob, generationActivity: "waiting" }), /Waiting for image files/);
assert.match(emptyBatchMessage({ ...emptyMjJob, generationActivity: "unavailable" }), /No MJ image files are available in Genesis/);
assert.equal(emptyBatchMessage({ ...emptyMjJob, generationActivity: "downloading" }).includes("first one is generating"), false);

const illustratedPlan = buildPlan({
  brief: {
    themeIt: "Christmas",
    themeEn: "Christmas",
    photoCount: 0,
    illustrationCount: 2,
    ratios: [{ ratio: "3:2", count: 2 }],
    frames: false,
    centralCopyspace: false,
    noText: true,
    notes: [],
  },
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 2,
  variety: 1,
  creative: {
    visualStyle: "illustration",
    lighting: "auto",
    framing: "auto",
    people: "none",
    copySpace: "auto",
  },
});
for (const slot of illustratedPlan) {
  assert.equal(slot.style, "illustration");
  assert.equal((slot.prompt.match(/2D flat vector digital illustration/g) ?? []).length, 1);
  assert.match(slot.prompt, /crisp outlines/);
  assert.match(slot.prompt, /Objects and spaces only/i);
  assert.equal(/\bCamera:/.test(slot.prompt), false);
  assert.equal(/\b(window light|soft diffused studio light|DSLR|shallow depth of field)\b/i.test(slot.prompt), false);
}
const renderBrief = stockBrief({
  themeIt: "Christmas",
  customPrompt: "",
  targetCount: 4,
  ratio: "3:2",
  visualStyle: "render3d",
});
assert.equal(renderBrief.photoCount, 0);
assert.equal(renderBrief.illustrationCount, 4);
assert.equal(twistShare(0.1), 0);
assert.equal(twistShare(0.25), 0);
assert.equal(twistShare(1), 0.55);
const classicScenes = assembleThemeScenes({ themeEn: "Christmas", drafts: [], count: 8, variety: 0.1 });
assert.equal(classicScenes.some((scene) => /biker|tropical beach|laundromat|self-checkout/i.test(scene)), false);
assert.equal(classicScenes.some((scene) => /Another Christmas frame/.test(scene)), false);
const quirkyScenes = assembleThemeScenes({ themeEn: "Christmas", drafts: [], count: 20, variety: 1 });
assert.deepEqual(quirkyScenes.filter((scene) => !sceneFitsTheme(scene, "Christmas")), []);
assert.equal(quirkyScenes.some((scene) => /bus stop|tropical beach|tiny sleigh|Ferris wheel|laundry|treadmill|serves carrots|tiny seated Santa|penguin delivering|ice cream cart|life-sized house|toy train/i.test(scene)), true);
assert.equal(quirkyScenes.some((scene) => /Santa Claus/i.test(scene)), true);
assert.equal(quirkyScenes.some((scene) => /Another Christmas frame/.test(scene)), false);
const quirkyAgain = assembleThemeScenes({ themeEn: "Christmas", drafts: [], count: 20, variety: 1 });
assert.notEqual(quirkyScenes.join("\n"), quirkyAgain.join("\n"));
const chefBrief = stockBrief({
  themeIt: "Cat",
  customPrompt: "chef cat",
  targetCount: 6,
  ratio: "3:2",
});
assert.equal(chefBrief.themeEn, "a cat — chef cat");
assert.match(chefBrief.themeEn, /\bcat\b/i);
assert.match(chefBrief.themeEn, /\bchef\b/i);
assert.equal(coreSubject(chefBrief), "a cat — chef cat");
const chefPlan = buildPlan({
  brief: chefBrief,
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 6,
  variety: 1,
  creative: parseCreative({ visualStyle: "photo", lighting: "auto", people: "auto" }),
});
assert.equal(chefPlan.length, 6);
for (const slot of chefPlan) {
  assert.match(slot.prompt, /chef/i);
  assert.equal(/\bbiker\b/i.test(slot.prompt), false);
}
const chefPlanner = scenePlannerSystem(0.7, parseCreative({ visualStyle: "photo" }), "chef cat");
assert.match(chefPlanner, /chef cat/i);
assert.match(chefPlanner, /every scene must depict that exact subject and role/i);
assert.match(chefPlanner, /Never change "chef" into "biker"/);
const swapped = assembleThemeScenes({
  themeEn: "a cat",
  drafts: ["A chef cat biker in a leather jacket riding a chopper"],
  count: 4,
  variety: 1,
  subjectLock: "chef cat",
});
assert.equal(swapped.some((scene) => /\bbiker\b/i.test(scene)), false);
assert.equal(swapped.every((scene) => /chef cat/i.test(scene)), true);
const catChef = stockBrief({
  themeIt: "Cat",
  customPrompt: "chef",
  targetCount: 4,
  ratio: "3:2",
});
assert.equal(catChef.themeEn, "a cat — chef");
assert.equal(catChef.baseSubject, "a cat");
assert.equal(coreSubject(catChef), "a cat — chef");
assert.equal(categorySubject(catChef), "a cat");
assert.equal(categorySubject({ themeEn: "a long custom prompt about rockets", notes: ["a long custom prompt about rockets"] }), "");
const catChefPlan = buildPlan({
  brief: catChef,
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 4,
  variety: 1,
  creative: parseCreative({ visualStyle: "photo", lighting: "auto", people: "auto" }),
});
assert.equal(catChefPlan.length, 4);
for (const slot of catChefPlan) {
  assert.match(slot.prompt, /\bcat\b/i);
  assert.match(slot.prompt, /\bchef\b/i);
}
const plate = enforceSubject("Salmon searing in a pan beside a sushi platter", "a cat — chef");
assert.match(plate, /\bcat\b/i);
assert.match(plate, /\bchef\b/i);
assert.match(plate, /visibly cooking/i);
const catChefPlanner = scenePlannerSystem(0.7, parseCreative({ visualStyle: "photo" }), "a cat — chef");
assert.match(catChefPlanner, /a cat — chef/);
assert.match(catChefPlanner, /visibly present in every scene as the chef/i);
assert.equal(/sushi chef/i.test(catChefPlanner), false);
const cleanedPhotoWords = stripPhotoLanguage(
  "A photorealistic photograph shot on a DSLR camera lens with bokeh, depth of field, DOF, natural light, skin pores, and cinematic lighting.",
);
assert.equal(
  /\b(photo|photograph|photorealistic|camera|lens|bokeh|depth of field|DOF|DSLR|natural light|skin pores|cinematic lighting)\b/i.test(cleanedPhotoWords),
  false,
);
const illustratedLeak = buildPlan({
  brief: stockBrief({ themeIt: "Cat", customPrompt: "", targetCount: 1, ratio: "1:1", visualStyle: "illustration" }),
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 1,
  variety: 1,
  scenes: ["A photorealistic DSLR photograph of a cat with bokeh, a camera lens, natural light, skin pores, and cinematic lighting."],
  creative: parseCreative({ visualStyle: "illustration", people: "auto" }),
});
const leakPrompt = illustratedLeak[0]?.prompt ?? "";
assert.equal(leakPrompt.startsWith(ILLUSTRATION_LOCK), true);
assert.equal(leakPrompt.split(ILLUSTRATION_LOCK).length - 1, 1);
const leakMiddle = leakPrompt.slice(ILLUSTRATION_LOCK.length);
assert.equal(
  /\b(photo|photograph|photorealistic|camera|lens|bokeh|DSLR|cinematic lighting|natural light|skin pores|depth of field)\b/i.test(leakMiddle),
  false,
);
assert.deepEqual(interleaveScenes([["one", "three"], ["two", "four"]]), ["one", "two", "three", "four"]);
assert.deepEqual(
  [...SCENE_WRITER_MODELS],
  ["google/gemini-3.8-flash", "openai/gpt-5.6-luna", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini"],
);
rememberScenes("chef cat", ["chef cat flambéing a pan in a bright kitchen"]);
assert.equal(rememberedScenes("chef cat").some((scene) => /flambéing|flambeing/i.test(scene)), true);
clearSceneMemory();
assert.equal(sceneTemperature(0), 0.75);
assert.equal(sceneTemperature(0.2), 0.78);
assert.equal(sceneTemperature(0.5), 0.83);
assert.equal(sceneTemperature(1), 0.9);
assert.equal(shouldPlanFreshScenes(0, false), true);
assert.equal(shouldPlanFreshScenes(0.33, false), true);
assert.equal(shouldPlanFreshScenes(0, true), false);
assert.equal(usesExactPrompt({ themeEn: "a red cup", notes: ["a red cup"] }, 0), true);
assert.equal(usesExactPrompt({ themeEn: "Christmas", notes: [] }, 0), false);
assert.equal(usesExactPrompt({ themeEn: "a cat — chef", notes: ["chef"] }, 0), false);
assert.match(scenePlannerSystem(0, parseCreative({ visualStyle: "photo" }), "Christmas"), /gingerbread|wreath|snowy cabin/i);
const foodPlan = buildPlan({
  brief: stockBrief({ themeIt: "Food & Drink", customPrompt: "", targetCount: 4, ratio: "3:2" }),
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 4,
  variety: 0.5,
  creative: parseCreative({ visualStyle: "photo", lighting: "dramatic", people: "auto", background: "scene" }),
});
assert.equal(foodPlan.length, 4);
for (const slot of foodPlan) {
  assert.equal(slot.prompt.includes("Fresh, appetizing food."), false);
  assert.match(slot.prompt, /dramatic studio rim lighting with rich contrast highlighting fresh, appetizing textures/);
  assert.equal(/chiaroscuro/i.test(slot.prompt), false);
}
const decayedPlan = buildPlan({
  brief: stockBrief({ themeIt: "Food & Drink", customPrompt: "rotten moldy fruit", targetCount: 2, ratio: "1:1" }),
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 2,
  variety: 0.5,
  creative: parseCreative({ visualStyle: "photo", lighting: "dramatic", people: "none" }),
});
for (const slot of decayedPlan) {
  assert.equal(/never rotten, spoiled, moldy, or wilted/i.test(slot.prompt), false);
  assert.equal(/chiaroscuro/i.test(slot.prompt), false);
}
const illustrationPlanner = scenePlannerSystem(1, {
  visualStyle: "illustration",
  lighting: "auto",
  framing: "auto",
  people: "none",
  copySpace: "auto",
});
assert.match(illustrationPlanner, /Do not mention a camera/);
assert.equal(/camera angles/i.test(illustrationPlanner), false);
assert.match(illustrationPlanner, /2D flat vector digital illustration/);
const dangling = interpretReview(
  '{"keep":false,"defect":"anatomy","reason":"A gloved hand holds the."}',
);
assert.equal(dangling?.verdict, "reject");
assert.equal(/holds the\.?$/i.test(dangling?.reason ?? ""), false);
const styleMiss = interpretReview(
  '{"keep":false,"defect":"style_mismatch","reason":"The submitted image is a."}',
  { style: "illustration" },
);
assert.equal(styleMiss?.verdict, "reject");
assert.equal(styleMiss?.reason, "The image is a realistic photograph instead of the requested illustration.");
assert.throws(() => settleReview('{"keep":'), QualityCheckError);
const inspector = holisticInspectorPrompt(
  { visualStyle: "illustration", lighting: "auto", framing: "auto", people: "none", copySpace: "auto" },
  "Santa on a motorcycle",
);
assert.match(inspector, /does NOT support its weight/);
assert.match(inspector, /The image is a realistic photograph instead of the requested illustration/);
assert.match(inspector, /Visible person or hand in a No People batch/);
assert.equal(/NEVER reject an image because its scenario is quirky/.test(inspector), false);
assert.match(inspector, /Do the scene inventory and physical checks internally/);
assert.match(inspector, /less than 100 visible output tokens/);
assert.match(inspector, /the WHOLE scene/);
assert.match(inspector, /animals, faces, proportions, perspective, shadows, reflections, clothing, architecture, vehicles, text/);
assert.match(inspector, /"decision":"keep\|reject\|review"/);
assert.match(inspector, /center of mass/);
assert.match(inspector, /closed cap, cork, lid/);
assert.equal(inspector.includes("Santa on a motorcycle"), false);
assert.equal(inspector.includes("Santa on a motorcycle"), false);
assert.equal(inspector.includes("Intended scene"), false);
assert.equal(/at a glance/i.test(inspector), false);
assert.equal(/normal viewing size/i.test(inspector), false);
assert.match(inspector, /Natural perspective occlusion with normal finger joints is a PERFECT hand/);
assert.match(inspector, /perspective foreshortening/i);
assert.match(inspector, /optical refraction/);
assert.match(inspector, /thumb on the outer side/);
assert.match(inspector, /orphan hand/);
assert.match(inspector, /screen faces the empty side of the desk/);
assert.match(inspector, /Default to keep/);
assert.match(inspector, /use decision review/i);
assert.match(inspector, /Carefully inspect every visible hand, face, object, and utensil/);
assert.match(inspector, /tines on both ends/);
assert.match(inspector, /Animal paws, fur, fabric folds, shadows, leaves, food shapes, and cutlery handles or tines are NOT human hands or people/);
assert.equal(inspector.includes("HAND & FINGER ANATOMY INSPECTION"), false);
const foodInspector = holisticInspectorPrompt(
  { visualStyle: "photo", lighting: "dramatic", framing: "auto", people: "none", copySpace: "auto" },
  "A bowl of fresh pasta",
);
assert.match(foodInspector, /fresh, healthy, appetizing food — never rotten, spoiled, moldy, or wilted/);
assert.match(foodInspector, /rotten, moldy, spoiled, or unappetizingly decayed/);
assert.equal(foodInspector.includes("A bowl of fresh pasta"), false);
const rottenInspector = holisticInspectorPrompt(
  { visualStyle: "photo", lighting: "dramatic", framing: "auto", people: "none", copySpace: "auto" },
  "A still life of rotten moldy fruit",
);
assert.equal(/never rotten, spoiled, moldy, or wilted/i.test(rottenInspector), false);
const doubleFork = interpretReview(
  '{"keep":false,"defect":"integrity","reason":"The fork has tines on both ends and no handle."}',
);
assert.equal(doubleFork?.verdict, "reject");
assert.match(doubleFork?.reason ?? "", /tines on both ends/i);
const hedgedAnatomy = interpretReview(
  '{"keep":false,"defect":"anatomy","reason":"The hand possibly has six fingers fused together."}',
);
assert.equal(hedgedAnatomy?.verdict, "reject");
assert.equal(juryVerdict("keep", "keep"), "keep");
assert.equal(juryVerdict("reject", "reject"), "reject");
assert.equal(juryVerdict("keep", "reject", "keep"), "keep");
assert.equal(juryVerdict("keep", "reject", "reject"), "reject");
assert.equal(juryVerdict("reject", "keep", "reject"), "reject");
assert.equal(qaEdge(1500), 1500);
assert.equal(qaEdge(1536), 1536);
assert.equal(qaEdge(4000), 1536);
const compactKeep = JSON.stringify({ decision: "keep", defect: "none", reason: CLEAR_KEEP_REASON, focus: null, score: 12, visual_group: "wide-room" });
assert.equal(parseCompactReview(compactKeep)?.result?.verdict, "keep");
assert.equal(parseCompactReview(compactKeep)?.result?.score, 12); // Rank never decides quality.
assert.equal(parseCompactReview(`\`\`\`json\n${compactKeep}\n\`\`\``)?.result?.verdict, "keep");
assert.equal(parseCompactReview(JSON.stringify({ keep: true, defect: "none", reason: "Everything in the scene looks consistent and commercially usable." }))?.result?.verdict, "keep");
assert.equal(parseCompactReview(JSON.stringify({ decision: "keep", defect: "none", reason: "No deformed hands or extra fingers are visible." }))?.result?.verdict, "keep");
assert.equal(parseCompactReview(JSON.stringify({ decision: "Keep", defect: "None", reason: "The scene looks natural and coherent." }))?.result?.verdict, "keep");
assert.equal(parseCompactReview(JSON.stringify({ decision: "reject", defect: "hands", reason: "The hand has six fingers fused into the cup." }))?.result?.defects[0].id, "anatomia");
assert.equal(parseCompactReview(JSON.stringify({ decision: "reject", defect: "object_continuity", reason: "The handle is disconnected from the cup." }))?.result?.verdict, "reject");
for (const defect of ["anatomy", "faces", "animals", "floating", "geometry", "perspective", "light", "food", "clothes", "architecture", "vehicles", "text", "artifacts", "framing", "theme"]) {
  const reply = parseCompactReview(JSON.stringify({ decision: "reject", defect, reason: "The visible structure is broken and does not connect correctly.", score: 99, focus: null }));
  assert.equal(reply?.result?.verdict, "reject");
  assert.equal(reply?.result?.defects.length, 1);
}
for (const invalid of ["", "keep", "not JSON", '{"decision":"keep"', "null", "[]", `[${compactKeep}]`, '{"keep":true}', '{"decision":"keep","defect":"none","reason":"parser error"}']) {
  assert.equal(parseCompactReview(invalid), null, invalid);
}
for (const contradiction of [
  { decision: "keep", keep: false, defect: "none", reason: CLEAR_KEEP_REASON },
  { decision: "keep", defect: "anatomy", reason: "The hand has extra fused fingers." },
  { decision: "keep", defect: "none", reason: "The hand has extra fused fingers." },
  { decision: "keep", defect: "none", reason: CLEAR_KEEP_REASON, physical_and_anatomical_check: "The table leg floats above the floor." },
  { decision: "reject", defect: "none", reason: "The scene may contain an impossible support." },
  { decision: "reject", defect: "geometry", reason: "Possibly the handles are fused together." },
]) {
  assert.equal(parseCompactReview(JSON.stringify(contradiction))?.decision, "review");
  assert.equal(parseCompactReview(JSON.stringify(contradiction))?.result, null);
}
assert.equal(displayedReason({ verdict: "error", verdictSource: "qa", reason: "parser error" }), QA_ERROR_REASON);
assert.equal(displayedReason({ verdict: "error", verdictSource: "qa", reason: "Quality check unavailable. Review this image manually." }), QA_ERROR_REASON);
const blindUser = inspectorUserText({
  visualStyle: "illustration",
  people: "none",
  baseSubject: "a cat",
  notes: ["chef"],
});
assert.match(blindUser, /Requested Visual Style: illustration/);
assert.match(blindUser, /Requested People rule: none/);
assert.match(blindUser, /Category subject: a cat/);
assert.equal(blindUser.includes("Intended scene"), false);
assert.equal(/salmon|sushi platter/i.test(blindUser), false);
const lunaHand = interpretReview(
  '{"keep":false,"defect":"people","reason":"A human hand is clearly visible beside the paw."}',
);
const geminiClear = interpretReview('{"keep":true,"defect":"none","reason":"No person or hand is present."}');
const geminiHand = interpretReview(
  '{"keep":false,"defect":"people","reason":"A real human hand is in the frame."}',
);
assert.equal(lunaHand?.verdict, "reject");
assert.equal(
  needsPeopleConfirmation("none", { keep: false, defect: "people", reason: "A human hand is clearly visible beside the paw." }),
  true,
);
assert.equal(
  needsPeopleConfirmation("none", { keep: false, defect: "anatomy", reason: "A hand with extra fingers is visible." }),
  true,
);
assert.equal(
  needsPeopleConfirmation("none", { keep: false, defect: "anatomy", reason: "The face is warped and asymmetrical." }),
  false,
);
assert.equal(
  needsPeopleConfirmation("none", { keep: false, defect: "floating", reason: "The cup is floating above the table." }),
  false,
);
assert.equal(needsPeopleConfirmation("auto", { keep: false, defect: "people", reason: "A hand is visible." }), false);
assert.equal(resolveNoPeopleConfirmation(lunaHand!, geminiClear!).verdict, "keep");
assert.equal(resolveNoPeopleConfirmation(lunaHand!, geminiHand!).verdict, "reject");
assert.equal(resolveNoPeopleConfirmation(lunaHand!, null).verdict, "reject");
assert.equal(getModel("qwen/qwen-image-3")?.role, "photo");
const pourPlan = buildPlan({
  brief: {
    themeIt: "colazione",
    themeEn: "breakfast",
    photoCount: 24,
    illustrationCount: 0,
    ratios: [{ ratio: "3:2", count: 24 }],
    frames: false,
    centralCopyspace: false,
    noText: true,
    notes: [],
  },
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 24,
  variety: 1,
  scenes: [
    "milk poured into a cup of coffee during breakfast",
    "cream cascading into a latte from the left during breakfast",
    "another cup of coffee on a saucer during breakfast",
    "espresso poured into a glass demitasse during breakfast",
    "a stream of milk flowing into a mug during breakfast",
  ],
});
assert.equal(pourPlan.length, 24);
assert.equal(new Set(pourPlan.map((slot) => slot.prompt)).size, 24);
for (const slot of pourPlan) {
  assert.match(slot.prompt, /breakfast/i);
  assert.equal(/\b(violin|umbrella|telescope|hammer|suitcase|apron)\b/i.test(slot.prompt), false);
}
assert.equal(
  pourPlan.filter((slot) => /pour|cup|latte|coffee|milk|espresso|cascad/i.test(slot.prompt)).length,
  1,
);
assert.equal(new Set(pourPlan.slice(0, 6).map((slot) => slot.framing)).size, 6);
assert.equal(promptForKeptCount(pourPlan, 0)?.prompt, pourPlan[0]?.prompt);
assert.equal(
  /pour|cup|latte|coffee|milk|espresso|cascad/i.test(promptForKeptCount(pourPlan, 1)?.prompt ?? ""),
  false,
);
const repeated = [
  pourPlan[0]!,
  { ...pourPlan[0]!, index: 1 },
  { ...pourPlan[1]!, index: 2 },
];
assert.equal(promptForKeptCount(repeated, 0)?.index, 0);
assert.equal(promptForKeptCount(repeated, 1)?.index, 2);
assert.equal(conceptCursor([]), 0);
assert.equal(conceptCursor([0, 0]), 1);
assert.equal(conceptCursor([0]), 1);
assert.equal(conceptCursor([0, 4]), 2);
assert.equal(PROMPT_REJECT_LIMIT, 2);
assert.equal(UPSCALE_LANES, 2);
assert.equal(generationWidth({ lanes: 2, attemptCount: 0, safetyCap: 10, remainingNeeded: 8 }), 2);
assert.equal(generationWidth({ lanes: 4, attemptCount: 0, safetyCap: 10, remainingNeeded: 2 }), 2);
assert.equal(generationWidth({ lanes: 4, attemptCount: 0, safetyCap: 10, remainingNeeded: 1 }), 1);
assert.equal(generationWidth({ lanes: 10, attemptCount: 0, safetyCap: 60, remainingNeeded: 3 }), 3);
assert.equal(generationWidth({ lanes: 10, attemptCount: 0, safetyCap: 60, remainingNeeded: 20 }), 10);
assert.equal(waveSize(10, 3), 3);
assert.equal(waveSize(10, 2), 2);
assert.equal(QA_CONCURRENCY, 10);
assert.equal(
  launchWidth({
    lanes: 10,
    keptCount: 0,
    inFlightGenerations: 0,
    inFlightQa: 0,
    targetCount: 2,
    attemptCount: 0,
    safetyCap: 6,
  }),
  2,
);
assert.equal(
  launchWidth({
    lanes: 10,
    keptCount: 8,
    inFlightGenerations: 1,
    inFlightQa: 1,
    targetCount: 10,
    attemptCount: 8,
    safetyCap: 30,
  }),
  0,
);
assert.equal(
  displayedReason({ verdict: "pending", verdictSource: "pending", reason: JUDGING_REASON }),
  "Judging QA...",
);
assert.equal(clampGenerationLanes(10), 10);
assert.equal(clampGenerationLanes(8), 8);
assert.equal(clampGenerationLanes(7), 2);
assert.equal(generationWidth({ lanes: 4, attemptCount: 9, safetyCap: 10, remainingNeeded: 5 }), 1);
assert.equal(generationWidth({ lanes: 2, attemptCount: 10, safetyCap: 10, remainingNeeded: 4 }), 0);
const parallel = selectGenerationSlots({ plan: pourPlan, images: [], width: 4 });
assert.equal(parallel.length, 4);
assert.equal(new Set(parallel.map((slot) => slot.index)).size, 4);
assert.equal(new Set(parallel.map((slot) => slot.conceptKey)).size, 4);
const firstSlot = parallel[0]!;
const retryOnce = selectGenerationSlots({
  plan: pourPlan,
  images: [{ slotIndex: firstSlot.index, verdict: "reject" }],
  width: 2,
});
assert.equal(retryOnce[0]?.index, firstSlot.index);
const abandoned = selectGenerationSlots({
  plan: pourPlan,
  images: [
    { slotIndex: firstSlot.index, verdict: "reject" },
    { slotIndex: firstSlot.index, verdict: "reject" },
  ],
  width: 2,
});
assert.equal(abandoned.some((slot) => slot.index === firstSlot.index), false);
const pendingHeld = selectGenerationSlots({
  plan: pourPlan,
  images: [{ slotIndex: firstSlot.index, verdict: "pending" }],
  width: 2,
});
assert.equal(pendingHeld.some((slot) => slot.index === firstSlot.index), false);
const reservedHeld = selectGenerationSlots({
  plan: pourPlan,
  images: [],
  width: 2,
  reserved: [firstSlot.index],
});
assert.equal(reservedHeld.some((slot) => slot.index === firstSlot.index), false);
assert.equal(nextUpscaleLanes(2, false), 2);
assert.equal(nextUpscaleLanes(3, false), 2);
assert.equal(nextUpscaleLanes(2, true), 1);
assert.equal(nextUpscaleLanes(1, true), 1);
assert.equal(isGpuMemoryFailure("vkAllocateMemory failed: VK_ERROR_OUT_OF_DEVICE_MEMORY"), true);
assert.equal(isGpuMemoryFailure("out of memory"), true);
assert.equal(isGpuMemoryFailure(VULKAN_MISSING), false);
assert.equal(isGpuMemoryFailure("missing vcomp140.dll"), false);
assert.equal(imageRetryDelayMs(null, 0), 2000);
assert.equal(imageRetryDelayMs(null, 1), 4000);
assert.equal(imageRetryDelayMs(null, 2), 8000);
assert.equal(imageRetryDelayMs("120", 0), 30000);
assert.equal(imageRetryDelayMs("2", 0), 2000);
assert.equal(PK_CONCURRENCY, 10);
assert.deepEqual([...PK_RETRY_DELAYS_MS], [2000, 4000, 7000]);
assert.equal(providerBackoffMs(0), 1500);
assert.equal(providerBackoffMs(1), 3000);
assert.equal(DIRECT_VARIETY, 0.15);
assert.equal(USER_STOP_MESSAGE, "Batch stopped by user");
assert.equal(DESTINATION_REQUIRED, "Please select a destination folder before starting the batch.");
assert.equal(TEMPORARY_PROVIDER_MESSAGE.includes("{"), false);
assert.deepEqual(shapeKeywords(["red apple", "Apple", "linen"], false), ["red", "apple", "linen"]);
assert.equal(shapeKeywords(["red apple", "linen cloth"], true).length, 2);
const directPlan = buildPlan({
  brief: {
    themeIt: "ceramic mugs on linen",
    themeEn: "ceramic mugs on linen",
    photoCount: 4,
    illustrationCount: 0,
    ratios: [{ ratio: "3:2", count: 4 }],
    frames: false,
    centralCopyspace: false,
    noText: true,
    notes: [],
  },
  modelId: DEFAULT_MODEL_ID,
  safetyCap: 4,
  scenes: ["ceramic mugs on linen"],
  variety: 0,
  directText: "ceramic mugs on linen",
  creative: parseCreative({ visualStyle: "photo", lighting: "golden", framing: "flatlay", people: "none", copySpace: "side" }),
});
assert.match(directPlan[0]?.prompt ?? "", /^ceramic mugs on linen/);
assert.match(directPlan[1]?.prompt ?? "", /^ceramic mugs on linen/);
assert.match(directPlan[0]?.prompt ?? "", /Objects and spaces only/);
assert.match(directPlan[0]?.prompt ?? "", /copy space/i);

// All preset categories use the same compact builder at all four variety levels.
const interiorGuidance = scenePlannerSystem(1, parseCreative({ visualStyle: "illustration", people: "with" }), "a home interior");
assert.match(interiorGuidance, /one clear visual paradox/);
assert.match(interiorGuidance, /interior itself as the main subject/);
assert.match(interiorGuidance, /show them naturally using the space/);
for (const theme of STOCK_THEMES) {
  for (const variety of [0, 0.35, 0.7, 1]) {
    for (const visualStyle of ["photo", "illustration", "render3d"] as const) {
      const catalogPlan = buildPlan({
        brief: stockBrief({ themeIt: theme.it, customPrompt: "", targetCount: 4, ratio: "3:2", visualStyle }),
        modelId: DEFAULT_MODEL_ID,
        safetyCap: 4,
        variety,
        creative: parseCreative({ visualStyle }),
      });
      assert.ok(catalogPlan.length > 0, `${theme.it} / ${visualStyle} / ${variety}`);
      for (const slot of catalogPlan) {
        assert.ok(slot.prompt.split(/\s+/).length <= 65, `${theme.it}: ${slot.prompt}`);
        assert.equal(/This is a coherent|Direction:|Correct anatomy only/.test(slot.prompt), false);
        assert.equal(/Natural anatomy|coherent objects|No text, logos|watermarks|body parts|Fresh, appetizing food\.|NOT a real-world photograph|not a photograph/i.test(slot.prompt), false);
        assert.equal(slot.variety, variety);
        assert.equal(slot.style, visualStyle);
      }
      const instructions = scenePlannerSystem(variety, parseCreative({ visualStyle }), theme.en);
      assert.match(instructions, /at most 28 words/);
      assert.match(instructions, /visible main subject without reading a caption/);
      assert.equal(/Never reuse worn-out stock/.test(instructions), false);
      if (variety === 1) assert.match(instructions, /Weird \/ Paradox/);
    }
  }
}
for (const [theme, good, bad] of [
  ["Christmas", "Santa Claus loading presents onto a Christmas sleigh", "A woman cooking a normal meal for Christmas"],
  ["health", "A doctor measuring a patient's blood pressure", "A woman cooking a normal meal for health"],
  ["technology", "A robot sorting microchips in a laboratory", "A woman walking to work for technology"],
  ["the office", "Colleagues planning a project around an office desk", "A family cooking dinner for the office"],
  ["food", "Fresh pasta with tomatoes and basil on a ceramic plate", "A woman walking along a street thinking about food"],
  ["a dog", "A golden retriever catching a ball", "A decorated Christmas tree"],
  ["Halloween", "A glowing jack-o-lantern on stone steps", "A woman preparing dinner for Halloween"],
] as const) {
  assert.equal(sceneFitsTheme(good, theme), true, good);
  assert.equal(sceneFitsTheme(bad, theme), false, bad);
  const filtered = buildPlan({
    brief: { ...similarBrief, themeEn: theme, themeIt: theme },
    modelId: DEFAULT_MODEL_ID,
    safetyCap: 1,
    scenes: [bad],
    creative: parseCreative({}),
  });
  assert.ok(filtered.length > 0);
  assert.equal(filtered[0].prompt.includes(bad), false);
}
const santaMix = includeSanta(["Christmas baubles on pine branches", "A Christmas market stall"], "Christmas", 6);
assert.equal(santaMix.some((scene) => /Santa/.test(scene)), true);
assert.deepEqual(includeSanta(["A Christmas tree"], "Christmas — blue decorations only", 6), ["A Christmas tree"]);
const christmasNoPeople = buildPlan({
  brief: { ...similarBrief }, modelId: DEFAULT_MODEL_ID, safetyCap: 1,
  scenes: ["Santa Claus carrying Christmas gifts"],
  creative: parseCreative({ people: "none" }),
});
assert.match(christmasNoPeople[0].prompt, /Santa figurine/);
assert.match(christmasNoPeople[0].prompt, /Objects and spaces only/);
const preservedCustom = "A blue ceramic teapot shaped like a whale, with a tiny brass handle and a lid shaped like a seashell";
const preserved = buildPlan({
  brief: stockBrief({ themeIt: CUSTOM_THEME, customPrompt: preservedCustom, targetCount: 1, ratio: "1:1" }),
  modelId: DEFAULT_MODEL_ID, safetyCap: 1, directText: preservedCustom,
  creative: parseCreative({}),
});
assert.equal(preserved[0].prompt.startsWith(preservedCustom), true);
assert.equal(getModel("google/gemini-3.1-flash-image")?.name, "Nano Banana 2");
for (const removedId of [
  "krea/krea-2-medium-turbo", "sourceful/riverflow-v2.5-fast", "recraft/recraft-v4.1",
  "bytedance-seed/seedream-5-0-lite", "microsoft/mai-image-2.6", "google/gemini-2.5-flash-image",
]) {
  assert.equal(getModel(removedId), undefined);
  assert.equal(resolveModelId(removedId), DEFAULT_MODEL_ID);
}
assert.deepEqual(MODELS.map((model) => model.id), [
  "openai/gpt-image-2.5-sunburst", "qwen/qwen-image-2.1-turbo", "qwen/qwen-image-3",
  "x-ai/grok-imagine-image-2.0", "google/gemini-3.1-flash-image",
  "microsoft/mai-image-2.7-flash",
]);
assert.equal(previewRatio("microsoft/mai-image-2.7-flash", "3:2").crop, false);
assert.equal(previewRatio("microsoft/mai-image-2.7-flash", "21:9").generated, "16:9");
assert.equal(MAX_TARGET, 1000);
assert.equal(attemptBudget(1), 11);
assert.equal(attemptBudget(25), 75);
assert.equal(attemptBudget(500), 1500);
assert.equal(midjourneyAttemptBudget(5, 2), 32);
for (const target of [1, 5, 10, 25, 500, 1000]) {
  for (const maxKeep of [1, 2, 3, 4]) {
    const budget = midjourneyAttemptBudget(target, maxKeep);
    assert.equal(budget % MJ_IMAGES_PER_JOB, 0);
    assert.ok((budget / MJ_IMAGES_PER_JOB) * maxKeep >= target * 3);
  }
}
assert.deepEqual([...cullChainFor("auto")], [
  "google/gemini-4-carbon",
  "openai/gpt-6.2-astra",
]);
assert.deepEqual([...cullChainFor("with")], [...cullChainFor("auto")]);
assert.deepEqual([...cullChainFor("with_people")], [...cullChainFor("auto")]);
assert.deepEqual([...cullChainFor("none")], [...cullChainFor("auto")]);
assert.deepEqual([...cullChainFor("no_people")], [...cullChainFor("none")]);
assert.equal(cullModelLabel("auto"), "Carbon");
assert.equal(cullModelLabel("none"), "Carbon");
assert.match(cullChecklistPrompt(), /HAND & FINGER ANATOMY INSPECTION/);
assert.match(cullChecklistPrompt(), /MUST be "reject"/);
assert.equal(
  displayedReason({ verdict: "keep", verdictSource: "qa", reason: "A person or a hand is visible." }),
  "No problem found.",
);
assert.equal(
  displayedReason({ verdict: "keep", verdictSource: "override", reason: "A person or a hand is visible." }),
  "Kept manually.",
);
assert.equal(
  interpretReview('{"verdict":"keep","reason":"A person or a hand is visible in the frame."}')?.reason,
  CLEAR_KEEP_REASON,
);
assert.equal(CULL_MODEL_PREFERRED, "google/gemini-4-carbon");
assert.equal(ACTIVE_CULL_JUDGE, CULL_JUDGES.carbon);
assert.equal(CULL_JUDGES.carbon.model, "google/gemini-4-carbon");
assert.equal(CULL_JUDGES.carbon.supportsReasoning, true);
assert.equal(resolveCullJudgeId(undefined), CULL_JUDGES.carbon.model);
assert.equal(resolveCullJudgeId(CULL_JUDGES.carbon.model), CULL_JUDGES.carbon.model);
assert.equal(getCullJudge("unsupported/judge"), undefined);
assert.match(judgeMenuLabel(CULL_JUDGES.carbon), /Carbon.*price unavailable/);
assert.match(judgeMenuLabel(CULL_JUDGES.carbon), /Carbon.*price unavailable/);
assert.deepEqual([...CULL_MODEL_FALLBACKS], [
  "openai/gpt-6.2-astra",
]);
assert.equal(displayedReason({ verdict: "keep", verdictSource: "generation", reason: "Ready for review." }), "AI judge disabled. This image has not been judged.");
assert.equal(MODELS.length, 6);
assert.equal(getModel(MIDJOURNEY_MODEL_ID)?.name, "Midjourney");
assert.equal(resolveModelId(MIDJOURNEY_MODEL_ID), MIDJOURNEY_MODEL_ID);
assert.equal(previewRatio(MIDJOURNEY_MODEL_ID, "32:9").crop, false);
assert.equal(previewRatio(MIDJOURNEY_MODEL_ID, "32:9").generated, "32:9");
assert.equal(MJ_DEFAULT_VERSION, "8.2");
assert.equal(MJ_DEFAULT_JOBS, 5);
assert.equal(MJ_DEFAULT_MAX_KEEP, 2);
assert.equal(MJ_DEFAULT_VARIETY, 5);
assert.equal(MJ_STYLIZE.low, 50);
assert.equal(DEFAULT_MIDJOURNEY_SETTINGS.raw, true);
assert.equal(DEFAULT_MIDJOURNEY_SETTINGS.hd, false);
assert.equal(DEFAULT_MIDJOURNEY_SETTINGS.speed, "fast");
const stockPrompt = accompanyMidjourneyPrompt("A red cup on a table.", DEFAULT_MIDJOURNEY_SETTINGS, "3:2");
for (const version of ["8.1", "8.2"]) {
  const nativeHd = accompanyMidjourneyPrompt("A red cup.", normalizeMidjourneySettings({ version, hd: true }), "3:2");
  assert.match(nativeHd, new RegExp(`--v ${version.replace(".", "\\.")}\\b`));
  assert.equal(nativeHd.endsWith("--hd"), true);
  assert.equal(nativeHd.includes("--q"), false);
  const standard = accompanyMidjourneyPrompt("A red cup.", normalizeMidjourneySettings({ version, hd: false }), "3:2");
  assert.equal(standard.includes("--hd"), false);
}
assert.equal(stockPrompt, "A red cup on a table. --ar 3:2 --v 8.2 --raw --stylize 50 --chaos 5 --fast");
assert.equal(stockPrompt.includes("--video"), false);
assert.equal(stockPrompt.includes("--bs"), false);
assert.equal(stockPrompt.includes("--weird"), false);
const changed = accompanyMidjourneyPrompt("A red cup.", normalizeMidjourneySettings({ version: "7", stylize: "high", weird: 20, variety: 0, raw: false, hd: true, speed: "relax", maxKeep: 4 }), "16:9");
assert.equal(changed, "A red cup. --ar 16:9 --v 7 --stylize 250 --weird 20 --relax --q 2");
assert.equal(changed.includes("raw"), false);
assert.equal(changed.includes("--chaos"), false);
assert.equal(
  accompanyMidjourneyPrompt("A cup.", normalizeMidjourneySettings({ version: "7", raw: true, variety: 0 }), "1:1"),
  "A cup. --ar 1:1 --v 7 --style raw --stylize 50 --fast",
);
const legacyHd = accompanyMidjourneyPrompt("A cup.", normalizeMidjourneySettings({ version: "5.2", hd: true, raw: false, variety: 0, weird: 0 }), "1:1");
assert.equal(legacyHd.includes("--hd"), true);
assert.equal(legacyHd.includes("--q 2"), false);

const mjLogic = createRequire(import.meta.url)("../desktop/midjourney-logic.js") as {
  CHROME_UA: string;
  LOGIN_BANNER: string;
  SUBMIT_GAP_MS: number;
  PAGE_PROBE: string;
  classifySession: (input: { cookies?: Array<string | { name: string }>; page?: { url?: string; title?: string; prompt?: boolean; avatar?: boolean; userId?: string; signIn?: boolean } | null }) => { connected: boolean; ready: boolean };
  createSubmitLock: (gapMs?: number) => { run: <T>(task: () => Promise<T>) => Promise<T> };
  submitBody: (prompt: string, mode: string, userId: string) => { f: { mode: string; private: boolean }; channelId: string; t: string; prompt: string };
  readSubmitResult: (status: number, body: unknown) => { jobId?: string; queued?: boolean; error?: string; detail?: string };
  readJobStatus: (jobId: string, status: number, body: unknown) => { state?: string; status?: string; error?: string };
  jobState: (record: { current_status?: string } | null) => string;
  capturedJobId: (seen: Array<{ status: number; body: unknown }>) => { jobId?: string; error?: string } | null;
  fullImageCandidates: (jobId: string) => string[][];
  JOB_STATUS_SOURCE: string;
  looksLikeGate: (url: string, title: string) => boolean;
};
assert.equal(mjLogic.CHROME_UA.includes("Electron"), false);
assert.equal(mjLogic.CHROME_UA.includes("Chrome/"), true);
assert.equal(mjLogic.SUBMIT_GAP_MS, 1500);
assert.match(mjLogic.LOGIN_BANNER, /Sign in to Midjourney/);
assert.match(mjLogic.LOGIN_BANNER, /closes when Genesis confirms your connection/);
assert.match(mjLogic.PAGE_PROBE, /textarea/);
assert.match(mjLogic.PAGE_PROBE, /contenteditable/);
assert.match(mjLogic.PAGE_PROBE, /avatar/i);
assert.equal(mjLogic.looksLikeGate("https://www.midjourney.com/imagine", "Midjourney"), false);
assert.equal(mjLogic.looksLikeGate("https://www.midjourney.com/login", "Login"), true);
assert.equal(mjLogic.looksLikeGate("https://www.midjourney.com/imagine", "Just a moment..."), true);
assert.deepEqual(mjLogic.classifySession({ cookies: [] }), { connected: false, ready: false, gate: false, hasCookies: false });
assert.equal(mjLogic.classifySession({ cookies: ["cf_clearance"] }).connected, false);
assert.equal(mjLogic.classifySession({ cookies: ["cf_clearance"] }).ready, true);
assert.equal(mjLogic.classifySession({ cookies: ["__session"] }).connected, true);
assert.equal(
  mjLogic.classifySession({
    cookies: [],
    page: { url: "https://www.midjourney.com/imagine", title: "Imagine", prompt: true, signIn: false },
  }).connected,
  true,
);
assert.equal(
  mjLogic.classifySession({
    cookies: [],
    page: { url: "https://www.midjourney.com/imagine", title: "Imagine", prompt: true, signIn: true },
  }).connected,
  false,
);
const newId = "11111111-2222-3333-4444-555555555555";
const submitted = mjLogic.submitBody("A red cup --ar 3:2", "fast", "user-1");
const v82Command = accompanyMidjourneyPrompt("A red cup.", normalizeMidjourneySettings({ version: "8.2", hd: true }), "3:2");
assert.equal(mjLogic.submitBody(v82Command, "fast", "user-1").prompt, v82Command);
assert.equal(submitted.channelId, "singleplayer_user-1");
assert.equal(submitted.t, "imagine");
assert.deepEqual(submitted.f, { mode: "fast", private: false });
assert.equal(mjLogic.submitBody("x", "relaxed", "u").f.mode, "relaxed");
assert.deepEqual(
  mjLogic.readSubmitResult(200, { success: [{ job_id: newId.toUpperCase(), is_queued: false }], failure: [] }),
  { jobId: newId, queued: false },
);
assert.deepEqual(mjLogic.readSubmitResult(403, null), { error: "session" });
assert.deepEqual(mjLogic.readSubmitResult(200, { success: [], failure: [{ message: "Banned prompt" }] }), {
  error: "failed",
  detail: "Banned prompt",
});
assert.equal(mjLogic.readSubmitResult(500, null).error, "failed");
assert.equal(mjLogic.readSubmitResult(200, { success: [{ job_id: "not-a-job" }] }).jobId, undefined);
assert.equal(mjLogic.jobState({ current_status: "completed" }), "done");
assert.equal(mjLogic.jobState({ current_status: "running" }), "running");
assert.equal(mjLogic.jobState({ current_status: "failed" }), "failed");
assert.equal(mjLogic.jobState({ current_status: "moderated" }), "failed");
assert.deepEqual(mjLogic.readJobStatus(newId, 200, [{ id: newId, current_status: "completed" }]), {
  state: "done",
  status: "completed",
});
assert.deepEqual(mjLogic.readJobStatus(newId, 200, [{ id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", current_status: "completed" }]), {
  state: "missing",
});
assert.deepEqual(mjLogic.readJobStatus(newId, 401, null), { error: "session" });
assert.equal(mjLogic.JOB_STATUS_SOURCE, "useJobSubmitter_fetchJobStatus");
assert.equal(mjLogic.capturedJobId([]), null);
assert.equal(mjLogic.capturedJobId([{ status: 200, body: { success: [{ job_id: newId }] } }])?.jobId, newId);
const candidates = mjLogic.fullImageCandidates(newId);
assert.equal(candidates.length, 4);
assert.deepEqual(candidates[2], [
  `https://cdn.midjourney.com/${newId}/0_2.png`,
  `https://cdn.midjourney.com/${newId}/0_2.jpeg`,
  `https://cdn.midjourney.com/${newId}/0_2.jpg`,
  `https://cdn.midjourney.com/${newId}/0_2.webp`,
]);
assert.equal(normalizeMidjourneySettings({ version: "8.2 --video" }).version, "8.2");
assert.deepEqual(
  selectSeriesKeeps(
    [
      { id: "defect-high", defect: true, score: 100 },
      { id: "clean-low", defect: false, score: 10 },
      { id: "clean-top", defect: false, score: 90 },
      { id: "clean-mid", defect: false, score: 40 },
    ],
    2,
    4,
  ),
  ["clean-top", "clean-mid"],
);
assert.deepEqual(
  selectSeriesKeeps(
    [
      { id: "a", defect: true, score: 99 },
      { id: "b", defect: false, score: 1 },
      { id: "c", defect: true, score: 100 },
      { id: "d", defect: true, score: 80 },
    ],
    4,
    4,
  ),
  ["b"],
);
assert.deepEqual(
  selectSeriesKeeps(
    [
      { id: "a", defect: true, score: 50 },
      { id: "b", defect: true, score: 50 },
      { id: "c", defect: true, score: 50 },
      { id: "d", defect: true, score: 50 },
    ],
    4,
    4,
  ),
  [],
);
assert.deepEqual(
  selectSeriesKeeps(
    [
      { id: "low", defect: false, score: 20 },
      { id: "high", defect: false, score: 80 },
    ],
    2,
    1,
  ),
  ["high"],
);
const similarPairs = [
  { id: "A2", defect: false, score: 89, similarTo: ["A1"] },
  { id: "B2", defect: false, score: 80, similarTo: ["B1"] },
  { id: "A1", defect: false, score: 92, similarTo: ["A2"] },
  { id: "B1", defect: false, score: 86, similarTo: ["B2"] },
  { id: "bad", defect: true, score: 100, similarTo: ["A1"] },
];
assert.deepEqual(selectSeriesKeeps(similarPairs, 2, 4), ["A1", "B1"]);
assert.deepEqual(selectSeriesKeeps(similarPairs, 4, 4), ["A1", "A2", "B1", "B2"]);
assert.deepEqual(selectSeriesKeeps(similarPairs, 3, 4), ["A1", "B1", "A2"]);
assert.deepEqual(
  selectSeriesKeeps(
    [
      { id: "only", defect: false, score: 70, similarTo: ["missing"] },
      { id: "twin", defect: false, score: 60, similarTo: ["only"] },
      { id: "third", defect: false, score: 50, similarTo: ["only"] },
      { id: "fourth", defect: false, score: 40, similarTo: ["only"] },
    ],
    2,
    4,
  ),
  ["only", "twin"],
);
assert.equal(readRankScore(101), 100);
assert.equal(readRankScore(-3), 0);
const rankedKeep = interpretReview('{"keep":true,"defect":"none","reason":"The picture is physically sound and shows no defect.","score":82}');
assert.equal(rankedKeep?.verdict, "keep");
assert.equal(rankedKeep?.score, 82);
const rankedDefect = interpretReview('{"keep":false,"defect":"anatomy","reason":"The hand has six fused fingers on the cup.","score":99}');
assert.equal(rankedDefect?.verdict, "reject");
assert.equal(rankedDefect?.score, 99);
assert.equal(MODELS[0]?.id, "openai/gpt-image-2.5-sunburst");
assert.equal(MODELS[1]?.id, DEFAULT_MODEL_ID);

for (const model of MODELS) {
  assert.equal(model.aspectRatios.includes("auto"), false);
  assert.equal(model.aspectRatios.some((ratio) => ratio.includes(".")), false);
  assert.ok(model.speed === "Fast" || model.speed === "Medium" || model.speed === "Slow");
}
assert.equal(formatUsd(0.009), "$0.009");
assert.equal(formatUsd(0.015), "$0.015");
assert.equal(formatUsd(0.03), "$0.030");
assert.equal(formatUsd(0.06), "$0.060");
assert.equal(formatUsd(0.069), "$0.069");
assert.equal(formatUsd(0.039), "$0.039");
assert.equal(formatUsd(0.005), "$0.005");
assert.equal(
  modelMenuLabel(getModel("openai/gpt-image-2.5-sunburst")!),
  "GPT Image 2.5 Sunburst · price unavailable",
);
assert.equal(
  modelMenuLabel(getModel("qwen/qwen-image-2.1-turbo")!),
  "Qwen Image 2.1 Turbo · price unavailable",
);
assert.equal(
  modelMenuLabel(getModel("google/gemini-3.1-flash-image")!),
  "Nano Banana 2 · price unavailable",
);
assert.match(openRouterAuthFailure(401, "User not found.") ?? "", /rejected the API key/);
assert.equal(openRouterAuthFailure(200, ""), null);
assert.equal(photoKeyworderAuthFailure(401, "Invalid API key."), PHOTOKEYWORDER_INVALID_KEY);
assert.equal(openRouterCreditMessage(402, "{\"error\":\"Insufficient credits\"}"), OPENROUTER_CREDIT_MESSAGE);
assert.equal(openRouterCreditMessage(400, "openrouter_credits"), OPENROUTER_CREDIT_MESSAGE);
assert.equal(/402|insufficient credits|\{/i.test(OPENROUTER_CREDIT_MESSAGE), false);
assert.equal(PHOTOKEYWORDER_CREDIT_MESSAGE.includes("photokeyworder.ai"), true);
assert.equal(photoKeyworderAuthFailure(400, "Either url or data is required."), null);
assert.throws(() => explicitAspectRatio("Auto"));
assert.throws(() => explicitAspectRatio(""));
const framed = constraintSentences(
  { ...coffee, noText: true },
  true,
  "32:9",
);
assert.match(framed, /border on all four sides/);
assert.match(framed, /Empty central third/);
assert.match(framed, /Subject and borders inset/);
assert.equal(/anatomy|logos|watermarks|center-cropped/.test(framed), false);
assert.equal(constraintSentences(formed, false, "3:2"), "");
const descriptivePrompt = buildPlan({
  brief: formed, modelId: DEFAULT_MODEL_ID, safetyCap: 1,
  scenes: ["Environmental portrait of Santa Claus loading Christmas presents onto a red sleigh beside reindeer"],
  creative: parseCreative({}),
})[0].prompt;
assert.equal(descriptivePrompt, "Commercial photograph. Environmental portrait of Santa Claus loading Christmas presents onto a red sleigh beside reindeer. soft morning light.");

const peopleControls = parseCreative({});
const peopleDeck = peopleFramingDecks(() => 0);
assert.notDeepEqual(peopleDeck.portraits, peopleFramingDecks(() => 0.999).portraits);
const portraitFrames = Array.from({ length: peopleDeck.portraits.length }, (_, index) =>
  peopleAutoFraming("A doctor standing in a clinic", peopleControls, index, peopleDeck)!.framing);
assert.equal(new Set(portraitFrames).size, 6);
assert.ok(portraitFrames.includes("close-up portrait"));
assert.ok(portraitFrames.includes("full-length portrait"));
for (const scene of ["A chef chopping vegetables", "A woman carrying gifts", "A family sitting beside a Christmas tree", "A newborn baby resting in a cot"]) {
  for (let index = 0; index < 12; index += 1) {
    assert.doesNotMatch(peopleAutoFraming(scene, peopleControls, index, peopleDeck)!.framing, /head-and-shoulders|close-up portrait/);
  }
}
for (let index = 0; index < 12; index += 1) {
  assert.doesNotMatch(peopleAutoFraming("An office professional standing with arms folded", peopleControls, index, peopleDeck)!.framing, /head-and-shoulders|close-up portrait/);
}
for (const scene of ["A ceramic Santa figurine beside Christmas gifts", "A chef cat cooking pasta", "A cat chef in a kitchen", "a cat — chef", "A red cup on a table"]) {
  assert.equal(depictsPeople(scene), false, scene);
  assert.equal(peopleAutoFraming(scene, peopleControls, 0, peopleDeck), null);
}
assert.equal(depictsPeople("A human chef teaching a cat chef"), true);
assert.equal(scenePeopleFraming("A waist-up portrait of a doctor with folded arms"), "waist-up portrait");
assert.equal(scenePeopleFraming("A close-up portrait of a woman smiling"), "close-up portrait");
assert.equal(peopleAutoFraming("A close-up portrait of a woman smiling", peopleControls, 0, peopleDeck)?.alreadyInScene, true);
for (const framing of ["closeup", "medium", "wide", "flatlay"] as const) {
  assert.equal(peopleAutoFraming("A doctor standing in a clinic", parseCreative({ framing }), 0, peopleDeck), null);
}
assert.equal(peopleAutoFraming("A doctor standing in a clinic", parseCreative({ people: "none" }), 0, peopleDeck), null);
assert.equal(peopleAutoFraming("A doctor standing in a clinic", parseCreative({ visualStyle: "illustration" }), 0, peopleDeck), null);
assert.equal(peopleVariationGuidance(parseCreative({ people: "none" })), "");
assert.equal(peopleVariationGuidance(parseCreative({ visualStyle: "render3d" })), "");
assert.match(peopleVariationGuidance(peopleControls, () => 0), /folded arms/);
assert.match(peopleVariationGuidance(parseCreative({ framing: "wide" }), () => 0), /Keep the selected wide framing/);
assert.doesNotMatch(peopleVariationGuidance(parseCreative({ framing: "flatlay" }), () => 0), /folded arms|head-and-shoulders/);
const poseScene = "A waist-up portrait of an office professional with folded arms, smiling at the camera beside a desk";
const posePrompt = buildPlan({
  brief: stockBrief({ themeIt: "Business & Office", customPrompt: "", targetCount: 1, ratio: "3:2" }),
  modelId: DEFAULT_MODEL_ID, safetyCap: 1, scenes: [poseScene], creative: peopleControls,
})[0].prompt;
assert.ok(posePrompt.includes(poseScene));
assert.equal((posePrompt.match(/waist-up/g) ?? []).length, 1);
assert.doesNotMatch(posePrompt, /wide environmental framing|anatomy|five fingers|correct limbs/);
const foldedPose = conceptOf("An office professional standing beside a desk with folded arms", ["the office"]);
const pocketPose = conceptOf("An office professional standing beside a desk with one hand in a pocket", ["the office"]);
assert.equal(conceptsConflict(foldedPose, pocketPose, 1), false);
assert.equal(conceptsConflict(foldedPose, conceptOf("An office professional standing beside a desk with crossed arms", ["the office"]), 1), true);
assert.deepEqual(conceptFromKey(conceptKey(foldedPose)), foldedPose);
assert.equal(depictsPeople("Colleagues discussing a project"), true);
assert.equal(depictsPeople("A shirt for a man"), false);
assert.equal(parseBackground("white"), "white");
assert.equal(parseBackground("invalid"), "auto");
assert.equal(parseBackground(undefined, "scene"), "scene");
assert.equal(backgroundClause("scene"), "");
assert.match(backgroundRules("black"), /seamless black background/);
assert.equal(canIsolateScene("A red apple", "fruit"), true);
assert.equal(canIsolateScene("A smiling doctor", "a doctor"), true);
for (const [scene, theme] of [
  ["Colleagues discussing a project", "the office"],
  ["A chef cooking dinner", "food"],
  ["A family beside a Christmas tree", "Christmas"],
  ["A Christmas market stall", "Christmas"],
  ["A dog on the beach", "a dog"],
] as const) assert.equal(canIsolateScene(scene, theme), false);
assert.equal(resolveBackground("auto", "A red apple", "fruit", () => 0.1), "white");
assert.equal(resolveBackground("auto", "A red apple", "fruit", () => 0.25), "black");
assert.equal(resolveBackground("auto", "A red apple", "fruit", () => 0.9), "scene");
assert.equal(resolveBackground("auto", "A red apple", "fruit", () => 0.1, true), "scene");
assert.equal(resolveBackground("scene", "A red apple", "fruit", () => 0.1), "scene");
assert.equal(resolveBackground("auto", "A dog isolated on a seamless white background", "a dog"), "white");
for (const background of ["white", "black"] as const) {
  for (const visualStyle of ["photo", "illustration", "render3d"] as const) {
    const isolated = buildPlan({
      brief: stockBrief({ themeIt: "Dog", customPrompt: "", targetCount: 2, ratio: "1:1", visualStyle }),
      modelId: DEFAULT_MODEL_ID, safetyCap: 2, variety: 0.7,
      scenes: ["A dog sitting", "A dog standing"],
      creative: parseCreative({ background, visualStyle, people: "none", framing: "medium", copySpace: "side" }),
    });
    assert.equal(isolated.length, 2);
    for (const slot of isolated) {
      assert.equal(slot.background, background);
      assert.match(slot.prompt, /\bcutout\b/i);
      if (background === "white") assert.match(slot.prompt, /shadowless/);
      assert.match(slot.prompt, background === "white" ? /Isolated on pure white, shadowless background/ : /Isolated on a seamless black background/);
      assert.match(slot.prompt, /copy space/);
      assert.match(slot.prompt, /Objects and spaces only/);
      assert.equal(slot.requestedRatio, "1:1");
    }
    assert.match(scenePlannerSystem(0.7, parseCreative({ background, visualStyle }), "a dog"), background === "white" ? /pure white/ : /seamless black background/);
    assert.match(scenePlannerSystem(0.7, parseCreative({ background, visualStyle }), "a dog"), /cutout/);
  }
  assert.match(holisticInspectorPrompt(parseCreative({ background })), background === "white" ? /pure white/ : /seamless black background/);
  assert.match(inspectorUserText({ visualStyle: "photo", people: "auto", background }), new RegExp(`isolated background: ${background}`));
}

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
for (const hd of [true, false]) {
  assert.match(exportSizeHint(MIDJOURNEY_MODEL_ID, "3:2", true, hd, "8.2"), /about 19 MP/);
  assert.match(exportSizeHint(MIDJOURNEY_MODEL_ID, "1:1", true, hd, "8.2"), /about 17 MP/);
}
assert.match(exportSizeHint(MIDJOURNEY_MODEL_ID, "3:2", false, true, "8.2"), /upscale off.*about 5 MP/);
assert.match(exportSizeHint(DEFAULT_MODEL_ID, "3:2", true), /about 25 MP/);
assert.match(exportSizeHint("qwen/qwen-image-3", "3:2", true), /about 27 MP/);
assert.match(exportSizeHint("qwen/qwen-image-3", "1:1", true), /about 41 MP/);
assert.match(exportSizeHint("google/gemini-3.1-flash-image", "2:3", true), /about 17 MP/);
assert.match(exportSizeHint(DEFAULT_MODEL_ID, "0:2", true), /valid aspect ratio/);
assert.match(exportSizeHint(MIDJOURNEY_MODEL_ID, "2:3", true, true, "7"), /depends/);
assert.equal(upscaleMode("x-ai/grok-imagine-image-2.0", true), "standard");
assert.equal(upscaleMode("microsoft/mai-image-2.7-flash", false), "standard");
assert.deepEqual(upscalePlan("qwen", 2048, 1365, "3:2"), { width: 1600, height: 1066, scale: 4 });
assert.deepEqual(upscalePlan("qwen", 2000, 1001, "2:1"), { width: 2000, height: 1001, scale: 4 });
assert.equal(modelFolderName("C:\\Genesis\\resources\\upscaler\\models"), "models");
assert.throws(() => upscaleArgs("/tmp/input.png", "/tmp/output.png", "C:\\Genesis\\weights"));
assert.equal(describeUpscaleExit(0, ""), null);
assert.equal(describeUpscaleExit(-1073741515, ""), VULKAN_MISSING);
assert.equal(describeUpscaleExit(3221225781, "module"), VULKAN_MISSING);
assert.equal(
  describeUpscaleExit(1, "The code execution cannot proceed because vulkan-1.dll was not found."),
  VULKAN_MISSING,
);
assert.match(VULKAN_MISSING, /not the agency file/);
const otherFailure = describeUpscaleExit(2, "vkAllocateMemory failed");
assert.match(otherFailure ?? "", /not the agency file/);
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
  {
    const lock = mjLogic.createSubmitLock(40);
    const starts: number[] = [];
    let outside = 0;
    let outsidePeak = 0;
    await Promise.all(
      [0, 1, 2].map(async () => {
        await lock.run(async () => {
          starts.push(Date.now());
        });
        outside += 1;
        outsidePeak = Math.max(outsidePeak, outside);
        await new Promise((resolve) => setTimeout(resolve, 90));
        outside -= 1;
      }),
    );
    assert.ok(starts[1] - starts[0] >= 35);
    assert.ok(starts[2] - starts[1] >= 35);
    assert.ok(outsidePeak >= 2);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lotto-secrets-"));
  process.env.LOTTO_DATA_DIR = dir;
  clearSceneMemory();
  // Exercise the real four-writer pipeline with controlled responses and no API charges.
  const previousFetch = globalThis.fetch;
  const previousPlanningKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "planning-test-key";
  try {
    for (const [themeIt, good, bad] of [
      ["Christmas", "Santa Claus placing gifts beneath a decorated Christmas tree", "A woman cooking a normal meal for Christmas"],
      ["Food & Drink", "Fresh pasta with tomatoes and basil on a ceramic plate", "A woman walking down a street thinking about food"],
      ["Business & Office", "Colleagues planning a project around an office desk", "A family cooking dinner for the office"],
      ["Dog", "A golden retriever catching a red ball", "A decorated Christmas tree"],
    ]) {
      clearSceneMemory();
      const calls: string[] = [];
      globalThis.fetch = async (url, init) => {
        assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
        const request = JSON.parse(String(init?.body)) as { model: string; messages: { content: string }[] };
        calls.push(request.model);
        assert.match(request.messages[0].content, /at most 28 words/);
        assert.match(request.messages[1].content, /Stock people variety/);
        assert.match(request.messages[1].content, /folded arms/);
        assert.match(request.messages[1].content, /Preserve the action, explicit user pose and gaze/);
        const poses = themeIt === "Business & Office" ? [
          "An office professional standing beside a desk with folded arms",
          "An office professional standing beside a desk with one hand in a pocket",
        ] : [];
        return Response.json({ choices: [{ message: { content: JSON.stringify({ scenes: [bad, `${good} ${"unnecessary detail ".repeat(30)}`, good, ...poses] }) } }] });
      };
      const planned = await planThemeScenes({
        brief: stockBrief({ themeIt, customPrompt: "", targetCount: 6, ratio: "3:2" }),
        count: 6, variety: 0.7, creative: parseCreative({}),
      });
      assert.deepEqual(calls.slice(0, SCENE_WRITER_MODELS.length), [...SCENE_WRITER_MODELS]);
      assert.ok(planned.includes(good), `${themeIt}: valid concrete subject was lost`);
      if (themeIt === "Business & Office") {
        assert.ok(planned.some((scene) => /folded arms/.test(scene)));
        assert.ok(planned.some((scene) => /hand in a pocket/.test(scene)));
      }
      assert.equal(planned.some((scene) => scene.includes(bad) || scene.includes("unnecessary detail")), false);
      assert.ok(planned.length > 0 && planned.length <= 6);
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previousPlanningKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousPlanningKey;
    clearSceneMemory();
  }
  {
    // Memory is per theme: a busy theme no longer pushes another theme's history out.
    clearSceneMemory();
    rememberScenes("a cat", ["a cat asleep in a cardboard box"]);
    rememberScenes("a dog", Array.from({ length: 400 }, (_, index) => `a dog scene number ${index}`));
    assert.deepEqual(rememberedScenes("a cat"), ["a cat asleep in a cardboard box"]);
    assert.equal(rememberedScenes("a dog").length, SCENE_MEMORY_PER_THEME);
    assert.equal(rememberedScenes("a dog").at(-1), "a dog scene number 399");
    rememberScenes("a cat", ["A cat asleep in a cardboard box."]);
    assert.equal(rememberedScenes("a cat").length, 1);
    clearSceneMemory();
  }
  {
    // Each writer gets its own territory and seed, earlier batches stay visible next to this batch,
    // and a short first round triggers a second round before templates fill gaps.
    clearSceneMemory();
    rememberScenes("a dog", ["A dog digging in a muddy garden bed"]);
    const previousFetch = globalThis.fetch;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "planning-test-key";
    const users: string[] = [];
    let writerCalls = 0;
    let dedupCalls = 0;
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as { model: string; messages: { content: string }[] };
      if (/USED scenes/.test(request.messages[1].content)) {
        dedupCalls += 1;
        assert.ok((SCENE_DEDUP_MODELS as readonly string[]).includes(request.model));
        // Scene 2 says the same thing as scene 1 in other words.
        return Response.json({ choices: [{ message: { content: JSON.stringify({ duplicates: [2] }) } }] });
      }
      users.push(request.messages[1].content);
      writerCalls += 1;
      const n = writerCalls;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ scenes: [
        `A dog napping on a sofa number ${n}`,
        `A dog dozing on a couch variant ${n}`,
        `A dog carrying a stick across a stream ${n}`,
      ] }) } }] });
    };
    try {
      const planned = await planThemeScenes({
        brief: stockBrief({ themeIt: "Dog", customPrompt: "", targetCount: 12, ratio: "3:2" }),
        count: 12, variety: 0.7, creative: parseCreative({}),
        avoid: ["A dog shaking water off on a lakeside dock"],
      });
      assert.equal(new Set(users.slice(0, 4).map((user) => user.match(/Your territory: ([^\n]+)/)?.[1])).size, 4);
      assert.equal(new Set(users.slice(0, 4).map((user) => user.match(/Creative seed (\w+)/)?.[1])).size, 4);
      assert.match(users[0]!, /Already planned in this batch[^\n]*lakeside dock/);
      assert.match(users[0]!, /Used in earlier batches[^\n]*muddy garden/);
      assert.match(users[0]!, /How many scenes: 5/);
      assert.ok(writerCalls > 4, "a second writer round fills the gaps");
      assert.ok(dedupCalls >= 1);
      assert.ok(planned.length > 0 && planned.length <= 12);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
      clearSceneMemory();
    }
  }
  {
    const previousFetch = globalThis.fetch;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "planning-test-key";
    try {
      globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '{"duplicates":[2]}' } }] });
      assert.deepEqual(
        await dropSemanticDuplicates({ candidates: ["a cat napping on a sofa", "a kitten dozing on a couch", "a cat chasing a laser dot"], used: [], theme: "a cat" }),
        ["a cat napping on a sofa", "a cat chasing a laser dot"],
      );
      globalThis.fetch = async () => Response.json({ choices: [{ message: { content: "not json" } }] });
      assert.deepEqual(await dropSemanticDuplicates({ candidates: ["one idea", "two idea"], used: [], theme: "x" }), ["one idea", "two idea"]);
      globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '{"duplicates":[1,2,3]}' } }] });
      assert.equal((await dropSemanticDuplicates({ candidates: ["a", "b", "c"], used: [], theme: "x" })).length, 3);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
    }
  }
  assert.notEqual(christmasExamples(() => 0), christmasExamples(() => 0.99));
  assert.match(scenePlannerSystem(1, parseCreative({}), "Christmas", () => 0.99), /Christmas trees? decorating itself/);
  rememberScenes("harbor christmas", ["lanterns along a christmas harbor at dusk"]);
  const memoryFile = path.join(dir, "scene-memory.json");
  const storedMemory = JSON.parse(fs.readFileSync(memoryFile, "utf8")) as { scene: string }[];
  assert.equal(storedMemory.some((item) => /harbor/i.test(item.scene)), true);
  assert.equal(rememberedScenes("harbor christmas").some((scene) => /harbor/i.test(scene)), true);
  clearSceneMemory();
  assert.equal(rememberedScenes("harbor christmas").length, 0);
  const sharp = (await import("sharp")).default;
  {
    for (const [width, height, mode, targetWidth, targetHeight, scale] of [
      [2688, 1792, "midjourney-hd", 1344, 896, 4],
      [1344, 896, "midjourney-hd", 672, 448, 4],
      [1791, 2687, "midjourney-hd", 896, 1344, 4],
      [1344, 896, "standard", 1344, 896, 4],
      [1536, 1024, "qwen", 1536, 1024, 4],
      [2400, 1600, "qwen", 1600, 1067, 4],
      [1600, 2400, "qwen", 1067, 1600, 4],
      [2048, 1024, "qwen", 2048, 1024, 4],
      [900, 2700, "qwen", 900, 2700, 4],
      [2048, 2048, "standard", 2048, 2048, 4],
    ] as const) {
      const name = `upscale-${width}-${height}-${mode}`;
      const source = path.join(dir, `${name}.jpg`);
      const prepared = path.join(dir, `${name}.png`);
      const original = await sharp({ create: { width, height, channels: 3, background: "white" } }).jpeg().toBuffer();
      fs.writeFileSync(source, original);
      assert.equal((await prepareUpscaleInput(source, prepared, mode)).scale, scale);
      const input = await sharp(prepared).metadata();
      assert.deepEqual([input.width, input.height], [targetWidth, targetHeight]);
      assert.deepEqual(fs.readFileSync(source), original);
    }
  }
  const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } } }).jpeg().toBuffer();
  // Exercise actual download rules without Electron, network access or paid jobs.
  {
    type DownloadReply = { status: number; type?: string; bytes?: Buffer | null };
    const downloads = createRequire(import.meta.url)("../desktop/midjourney-download.js") as {
      imageBytes: (type: string, bytes: Buffer) => Buffer | null;
      downloadImageCandidates: (urls: string[], options: {
        sessionFetch: (url: string, signal: AbortSignal, timeout: number) => Promise<DownloadReply>;
        pageFetch?: (url: string, signal: AbortSignal, timeout: number) => Promise<DownloadReply>;
        requestMs?: number; pageMs?: number; totalMs?: number;
      }) => Promise<{ bytes: Buffer | null; diagnostics: string[] }>;
    };
    assert.ok(red.length < 8000, "A valid compact JPEG used to be incorrectly discarded");
    assert.deepEqual(downloads.imageBytes("image/jpeg", red), red);
    assert.equal(downloads.imageBytes("", Buffer.from("<html>Cloudflare challenge, not image bytes</html>")), null);
    assert.equal(downloads.imageBytes("text/html", red), null);
    const urls = mjLogic.fullImageCandidates(newId)[0];
    const jpgFallback = await downloads.downloadImageCandidates(urls, {
      sessionFetch: async (url) => url.endsWith(".jpg") ? { status: 200, type: "image/jpeg", bytes: red } : { status: 404 },
    });
    assert.deepEqual(jpgFallback.bytes, red);
    assert.ok(jpgFallback.diagnostics.some((line) => line.includes("0_0.jpg session: OK")));
    const authenticatedFallback = await downloads.downloadImageCandidates([urls[0]], {
      sessionFetch: async () => ({ status: 403 }),
      pageFetch: async () => ({ status: 200, type: "image/jpeg", bytes: red }),
    });
    assert.deepEqual(authenticatedFallback.bytes, red);
    assert.match(authenticatedFallback.diagnostics.join(" "), /session: HTTP 403/);
    let timedOutSignal: AbortSignal | undefined;
    const recoveredTimeout = await downloads.downloadImageCandidates([urls[0]], {
      sessionFetch: (_url, signal) => { timedOutSignal = signal; return new Promise(() => {}); },
      pageFetch: async () => ({ status: 200, type: "image/jpeg", bytes: red }),
      requestMs: 5, totalMs: 100,
    });
    assert.equal(timedOutSignal?.aborted, true);
    assert.deepEqual(recoveredTimeout.bytes, red);
    const denied = await downloads.downloadImageCandidates([urls[0]], {
      sessionFetch: async () => ({ status: 403 }),
      pageFetch: async () => { throw new Error("Failed to fetch (CORS)"); },
    });
    assert.equal(denied.bytes, null);
    assert.match(denied.diagnostics.join(" "), /HTTP 403.*CORS/);
    const config = JSON.parse(fs.readFileSync(path.resolve("desktop/package.json"), "utf8"));
    assert.ok(config.build.files.includes("midjourney-download.js"), "Portable must contain the new transfer module");
  }
  // Real bridge client: recover file transfers by retrying the same remote job only.
  {
    const savedFetch = globalThis.fetch;
    const oldBridge = process.env.LOTTO_MJ_BRIDGE;
    const oldToken = process.env.LOTTO_MJ_BRIDGE_TOKEN;
    process.env.LOTTO_MJ_BRIDGE = "http://127.0.0.1:12345";
    process.env.LOTTO_MJ_BRIDGE_TOKEN = "bridge-test-token";
    try {
      for (const scenario of ["recover", "accepted", "denied", "status-error", "stopped-on-submit"] as const) {
        let submissions = 0; let fileCalls = 0; let statusCalls = 0;
        let acceptedId: string | undefined;
        const stop = new AbortController();
        const messages: string[] = [];
        const phases: string[] = [];
        globalThis.fetch = async (url, init) => {
          const route = new URL(String(url)).pathname;
          if (route === "/session") return Response.json({ connected: true, ready: true });
          if (route === "/submit") {
            submissions += 1;
            if (scenario === "stopped-on-submit") {
              stop.abort();
              assert.equal(init?.signal?.aborted, false);
            }
            return Response.json({ jobId: newId });
          }
          if (route === "/status") {
            statusCalls += 1;
            return Response.json(scenario === "status-error" ? { error: "status", detail: "status HTTP 503" } : { state: "done" });
          }
          if (route === "/files") {
            fileCalls += 1;
            assert.equal(JSON.parse(String(init?.body)).jobId, newId);
            return Response.json((scenario === "recover" && fileCalls >= 2) || scenario === "accepted"
              ? { images: Array.from({ length: 4 }, () => red.toString("base64")), diagnostics: ["slot 1: session: OK"] }
              : { error: "download", detail: "image 1/4 unavailable: HTTP 403", diagnostics: ["slot 1: session HTTP 403"] });
          }
          throw new Error(`Unexpected test URL ${url}`);
        };
        const request = () => requestMidjourneyImages({ prompt: "test image", mode: "fast", signal: stop.signal, acceptedJobId: scenario === "accepted" ? newId : undefined,
          onSubmitted: (id) => { acceptedId = id; }, onDiagnostic: (_level, message) => messages.push(message), onProgress: (phase) => phases.push(phase) });
        if (scenario === "stopped-on-submit") {
          await assert.rejects(request(), { name: "AbortError" });
          assert.equal(acceptedId, newId, "Stop must preserve the ID of an already submitted Midjourney job");
          assert.equal(submissions, 1);
          assert.equal(statusCalls, 0);
          continue;
        }
        if (scenario === "recover" || scenario === "accepted") {
          assert.equal((await request()).length, 4);
          assert.equal(fileCalls, scenario === "accepted" ? 1 : 2);
        } else {
          await assert.rejects(request(), (error: unknown) => error instanceof MidjourneyJobError && error.jobId === newId && error.phase === (scenario === "denied" ? "download" : "status"));
          assert.equal(fileCalls, scenario === "denied" ? 3 : 0);
          if (scenario === "status-error") assert.equal(statusCalls, 3);
        }
        assert.equal(submissions, scenario === "accepted" ? 0 : 1, "Recovery must not consume another MJ job");
        assert.deepEqual(phases, scenario === "recover" || scenario === "accepted" ? ["waiting", "downloading", "saving"]
          : scenario === "denied" ? ["waiting", "downloading", "unavailable"] : ["waiting", "unavailable"]);
        assert.ok(messages.some((message) => message.includes(newId)));
        if (scenario !== "accepted") assert.ok(messages.some((message) => message.includes(scenario === "status-error" ? "503" : "403")));
      }
    } finally {
      globalThis.fetch = savedFetch;
      if (oldBridge === undefined) delete process.env.LOTTO_MJ_BRIDGE; else process.env.LOTTO_MJ_BRIDGE = oldBridge;
      if (oldToken === undefined) delete process.env.LOTTO_MJ_BRIDGE_TOKEN; else process.env.LOTTO_MJ_BRIDGE_TOKEN = oldToken;
    }
  }
  const redder = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 210, g: 40, b: 35 } } }).jpeg().toBuffer();
  const blue = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 40, b: 180 } } }).jpeg().toBuffer();
  {
    type QaReply = string | Response | Error | ((signal: AbortSignal | null | undefined) => Promise<Response>);
    const previousFetch = globalThis.fetch;
    const previousKey = process.env.OPENROUTER_API_KEY;
    const previousTimeout = AbortSignal.timeout;
    process.env.OPENROUTER_API_KEY = "qa-test-key";
    const requests: { model: string; max_tokens: number; reasoning?: { effort: string }; messages: { content: unknown }[] }[] = [];
    const requestedLimits: number[] = [];
    assert.equal(QA_ATTEMPT_MS, 90_000);
    const reasoningEffort = (index: number) => requests[index].reasoning?.effort;
    let replies: QaReply[] = [];
    const response = (text: string) => Response.json({ choices: [{ message: { content: text } }] });
    const uncertain = JSON.stringify({ decision: "review", defect: "geometry", reason: "A contact point is too small to verify.", focus: [100, 100, 500, 500], score: 80 });
    const reject = JSON.stringify({ decision: "reject", defect: "floating", reason: "The bowl floats above the table without a visible support.", focus: null, score: 99 });
    const run = (values: QaReply[], signal?: AbortSignal, source = red) => {
      requests.length = 0;
      replies = [...values];
      return reviewImage(source, formed, parseCreative({}), "DO_NOT_SEND_THE_GENERATION_PROMPT", signal);
    };
    const imageUrls = (request: typeof requests[number]) => {
      const content = request.messages[1].content as { type: string; image_url?: { url: string } }[];
      return content.filter((part) => part.type === "image_url").map((part) => part.image_url!.url);
    };
    try {
      globalThis.fetch = async (url, init) => {
        assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        assert.ok([CULL_JUDGES.carbon.model, CULL_JUDGES.astra.model].includes(body.model));
        if (requests.length === 1) assert.equal(body.model, CULL_JUDGES.carbon.model);
        assert.ok(body.reasoning, "Judges support bounded reasoning");
        assert.equal(JSON.stringify(body).includes("DO_NOT_SEND_THE_GENERATION_PROMPT"), false);
        const reply = replies.shift();
        assert.notEqual(reply, undefined, "QA exceeded its request budget");
        if (reply instanceof Error) throw reply;
        if (typeof reply === "function") return reply(init?.signal);
        return reply instanceof Response ? reply : response(reply as string);
      };
      assert.equal((await run([compactKeep])).verdict, "keep");
      assert.equal(requests.length, 1);
      assert.equal(requests[0].max_tokens, QA_FIRST_TOKENS);
      assert.equal(reasoningEffort(0), "low");
      assert.equal((await run([reject])).verdict, "reject");
      assert.equal(requests.length, 1);
      assert.equal((await run([uncertain, reject])).verdict, "reject");
      assert.equal(requests.length, 2);
      assert.equal(requests[1].max_tokens, QA_DETAIL_TOKENS);
      assert.equal(reasoningEffort(1), "medium");
      assert.equal(imageUrls(requests[0]).length, 1);
      assert.equal(imageUrls(requests[1]).length, 2);
      assert.equal(imageUrls(requests[0])[0], imageUrls(requests[1])[0]);
      const cropMeta = await sharp(Buffer.from(imageUrls(requests[1])[1].split(",")[1], "base64")).metadata();
      assert.ok(cropMeta.width! < 64 && cropMeta.height! < 64);
      assert.equal((await run([uncertain, compactKeep])).verdict, "keep");
      await assert.rejects(run([uncertain, uncertain]), { name: "QualityCheckError", message: QA_DOUBT_REASON });
      assert.equal(JSON.stringify(requests[1]).includes("If this final inspection is still inconclusive"), true);
      assert.equal(requests.length, 2);
      const textReject = JSON.stringify({ decision: "reject", defect: "text", reason: "The label has malformed lettering.", focus: [200, 200, 700, 700] });
      assert.equal((await run([textReject, compactKeep])).verdict, "keep");
      assert.equal(imageUrls(requests[1]).length, 2);
      const genericUnreadable = JSON.stringify({ decision: "reject", defect: "artifacts", reason: "The words are unreadable.", focus: null });
      const largeTextFixture = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "grey" } }).jpeg().toBuffer();
      await assert.rejects(run([genericUnreadable, genericUnreadable], undefined, largeTextFixture), { message: QA_DOUBT_REASON });
      const frameWidth = async (index: number) => (await sharp(Buffer.from(imageUrls(requests[index])[0].split(",")[1], "base64")).metadata()).width;
      assert.equal(requests.length, 2);
      assert.equal(await frameWidth(0), 1536);
      assert.equal(await frameWidth(1), 2304);
      assert.equal(imageUrls(requests[1]).length, 1);
      const confirmedText = (focus: number[]) => JSON.stringify({ decision: "reject", defect: "text",
        reason: "The sign has two strokes visibly fused between adjacent letters.", focus, text_evidence: "deformed_letters" });
      assert.equal((await run([textReject, confirmedText([200, 200, 700, 700])])).verdict, "reject");
      await assert.rejects(run([textReject, confirmedText([0, 0, 1000, 1000])]), { message: QA_DOUBT_REASON });
      const inferredText = JSON.stringify({ decision: "reject", defect: "text",
        reason: "The text is unreadable.", focus: [200, 200, 700, 700], text_evidence: "deformed_letters" });
      await assert.rejects(run([textReject, inferredText]), { message: QA_DOUBT_REASON });
      assert.equal((await run([textReject, reject])).namedDefect, "floating", "An independently visible defect still warrants rejection");
      const badFocus = JSON.stringify({ decision: "review", defect: "geometry", reason: "The shape is unclear.", focus: [-1, 200, 5000, 400] });
      assert.equal((await run([badFocus, compactKeep])).verdict, "keep");
      assert.equal(imageUrls(requests[1]).length, 1);
      assert.equal((await run(["truncated JSON", compactKeep])).verdict, "keep");
      assert.equal(requests.length, 2);
      assert.equal(imageUrls(requests[1]).length, 1);
      await assert.rejects(run(["truncated JSON", "more invalid JSON", "invalid backup JSON"]), { name: "QualityCheckError", message: QA_INVALID_REASON });
      await assert.rejects(run([uncertain, "invalid detail", "more invalid JSON", "invalid backup JSON"]), { name: "QualityCheckError", message: QA_INVALID_REASON });
      assert.equal(requests.length, 4);
      assert.equal((await run([new TypeError("Network failure"), compactKeep])).verdict, "keep");
      await assert.rejects(run(Array(3).fill(new TypeError("Network failure"))), QualityCheckError);
      assert.equal(requests.length, 3);
      await assert.rejects(run([new Response("unauthorized", { status: 401 })]), QualityCheckError);
      assert.equal(requests.length, 1);
      await assert.rejects(run([new Response("insufficient credits", { status: 402 })]), { name: "OpenRouterCreditError" });
      assert.equal(requests.length, 1);
      assert.equal((await run([compactKeep])).verdict, "keep");
      assert.equal(requests[0].model, CULL_JUDGES.carbon.model);
      assert.equal(reasoningEffort(0), "low");
      assert.equal((await run([uncertain, reject])).verdict, "reject");
      assert.equal(requests[1].model, CULL_JUDGES.carbon.model);
      assert.equal(reasoningEffort(1), "medium");
      await assert.rejects(run(Array(3).fill(new Error("Provider failure"))), QualityCheckError);
      assert.equal(requests.length, 3);
      assert.deepEqual(requests.map(request => request.model), [CULL_JUDGES.carbon.model, CULL_JUDGES.carbon.model, CULL_JUDGES.astra.model]);
      assert.equal((await run([uncertain, new Error("Detail request failed"), compactKeep])).judgeModel, CULL_JUDGES.carbon.model);
      assert.deepEqual(requests.map(request => request.model), Array(3).fill(CULL_JUDGES.carbon.model));
      assert.equal((await run([new Response("provider forbidden", { status: 403 }), compactKeep])).judgeModel, CULL_JUDGES.carbon.model);
      assert.equal((await run([reject])).judgeModel, CULL_JUDGES.carbon.model);
      assert.equal(requests.length, 1, "A valid Carbon reject must never invoke Astra");
      const cancelled = new AbortController();
      cancelled.abort();
      await assert.rejects(run([], cancelled.signal), { name: "AbortError" });
      assert.equal(requests.length, 0);
      const cancelDuring = new AbortController();
      await assert.rejects(run([async () => { cancelDuring.abort(); return response(compactKeep); }], cancelDuring.signal), { name: "AbortError" });
      assert.equal(requests.length, 1);
      const waitForTimeout: QaReply = (signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      // Scale just the QA timers down; test both request deadlines without waiting 40s.
      AbortSignal.timeout = (milliseconds) => {
        requestedLimits.push(milliseconds);
        return previousTimeout(10);
      };
      const keepEventLoopAlive = setInterval(() => {}, 100);
      try {
        await assert.rejects(run([waitForTimeout, waitForTimeout, waitForTimeout]), { name: "QualityCheckError", message: QA_TIMEOUT_REASON });
        assert.equal(requests.length, 3);
        assert.deepEqual(requestedLimits, Array(3).fill(QA_ATTEMPT_MS));
        // Even a provider that returns a late Keep cannot override the total deadline.
        AbortSignal.timeout = () => previousTimeout(5);
        await assert.rejects(run(Array(3).fill(async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return response(compactKeep);
        })), QualityCheckError);
        assert.equal(requests.length, 3);
      } finally {
        clearInterval(keepEventLoopAlive);
      }
    } finally {
      AbortSignal.timeout = previousTimeout;
      globalThis.fetch = previousFetch;
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
    }
  }
  const redPrint = await visualPrint(red);
  const redderPrint = await visualPrint(redder);
  const bluePrint = await visualPrint(blue);
  assert.ok(visualSimilarity(redPrint, redderPrint) >= SIMILAR_THRESHOLD);
  assert.ok(visualSimilarity(redPrint, bluePrint) < SIMILAR_THRESHOLD);
  process.env.LOTTO_SECRETS_PATH = path.join(dir, "secrets.json");
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.PHOTOKEYWORDER_API_TOKEN;

  assert.equal(imageProviders().length, 2);
  assert.equal(imageProviders()[0]?.id, "openrouter");
  assert.equal(imageProviders()[0]?.secretField, "openrouter");
  assert.equal(imageProviders()[0]?.models.length, MODELS.length);
  assert.equal(imageProviders()[1]?.id, "midjourney");
  assert.equal(imageProviders()[1]?.secretField, undefined);
  assert.equal(imageProviders()[1]?.models.length, 1);
  assert.equal(generationBlocker(MIDJOURNEY_MODEL_ID), MJ_NOT_CONNECTED);
  await assert.rejects(requestMidjourneyImages({ prompt: "a red cup", mode: "fast" }), {
    name: "MidjourneySessionError",
    message: MJ_NOT_CONNECTED,
  });
  assert.deepEqual(readLocalSettings(), { outputFolder: null, compoundKeywords: false, keywording: DEFAULT_KEYWORDING_OPTIONS, upscaleEnabled: true, cullingMode: "auto" });
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "lotto-export-"));
  const savedSettings = updateLocalSettings({ outputFolder: exportDir, compoundKeywords: false });
  assert.equal(savedSettings.outputFolder, path.resolve(exportDir));
  assert.equal(savedSettings.compoundKeywords, false);
  const keptFolder = updateLocalSettings({ compoundKeywords: true });
  assert.equal(keptFolder.outputFolder, path.resolve(exportDir));
  assert.equal(keptFolder.compoundKeywords, true);
  assert.equal(keptFolder.upscaleEnabled, true);
  const upscaleOff = updateLocalSettings({ upscaleEnabled: false });
  assert.equal(upscaleOff.upscaleEnabled, false);
  assert.equal(updateLocalSettings({ upscaleEnabled: true }).upscaleEnabled, true);
  assert.equal(updateLocalSettings({ cullingMode: "manual" }).cullingMode, "manual");
  assert.equal(updateLocalSettings({ cullingMode: "auto" }).cullingMode, "auto");
  const gone = path.join(exportDir, "missing-folder");
  fs.writeFileSync(
    path.join(dir, "settings.json"),
    JSON.stringify({ outputFolder: gone, compoundKeywords: true }),
  );
  assert.equal(readLocalSettings().outputFolder, null);
  assert.equal(readLocalSettings().compoundKeywords, true);
  assert.equal(readLocalSettings().keywording.compoundKeywords, true, "Legacy keyword format is retained when adding preferences");
  updateLocalSettings({ outputFolder: exportDir });
  assert.equal(readLocalSettings().compoundKeywords, true);
  const sourceJpeg = path.join(dir, "agency-source.jpg");
  fs.writeFileSync(sourceJpeg, "jpeg");
  const published = publishAgencyJpeg(
    sourceJpeg,
    agencyExportName({ index: 0, title: "Christmas market" }),
  );
  assert.equal(path.dirname(published), path.resolve(exportDir));
  assert.equal(path.basename(published), "001-christmas-market.jpg");
  // A file can appear after Genesis has picked a name and before the actual copy.
  const contested = path.join(exportDir, "002-christmas-market.jpg");
  const copy = fs.copyFileSync;
  let injectedCollision = false;
  fs.copyFileSync = (source, dest, flags) => {
    if (dest === contested && !injectedCollision) {
      injectedCollision = true;
      fs.writeFileSync(contested, "other application");
    }
    copy(source, dest, flags);
  };
  try {
    const alternate = publishAgencyJpeg(sourceJpeg, path.basename(contested));
    assert.equal(fs.readFileSync(contested, "utf8"), "other application");
    assert.equal(path.basename(alternate), "002-christmas-market-2.jpg");
    assert.equal(fs.readFileSync(alternate, "utf8"), "jpeg");
  } finally {
    fs.copyFileSync = copy;
  }
  fs.writeFileSync(
    path.join(dir, "settings.json"),
    JSON.stringify({ outputFolder: gone, compoundKeywords: false }),
  );
  assert.throws(() => publishAgencyJpeg(sourceJpeg, "001.jpg"), /not the agency file/);
  await assert.rejects(() =>
    imageProvider().generate({
      modelId: DEFAULT_MODEL_ID,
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
  const loggedOut = clearSecret("photokeyworder");
  assert.equal(loggedOut.photokeyworder, false);
  assert.equal(loggedOut.openrouter, true);
  assert.equal(process.env.PHOTOKEYWORDER_API_TOKEN, undefined);
  assert.equal(process.env.OPENROUTER_API_KEY, "sk-or-test-secret");
  saveSecrets({ photokeyworder: "pk-test-secret" });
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
    generationBlocker(DEFAULT_MODEL_ID),
    "The OpenRouter API key is missing. It is required to generate images.",
  );
  assert.equal(
    await keywordBlocker(1),
    "The PhotoKeyworder API key is missing. A batch cannot start without keywording.",
  );

  const jobId = "job-long-side";
  createJob({
    id: jobId,
    orderText: "100 immagini di Natale",
    targetCount: 100,
    brief: christmas,
    modelId: DEFAULT_MODEL_ID,
    autoKeyword: true,
    safetyCap: 3,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1400,
  });
  assert.equal(getJobRow(jobId)?.long_side, 1400);
  assert.equal(getJobRow(jobId)?.generation_lanes, 2);
  assert.equal(toJobView(getJobRow(jobId)!).background, "scene");
  for (const background of ["auto", "scene", "white", "black"]) {
    createJob({ id: `background-${background}`, orderText: "a dog", targetCount: 1,
      brief: formed, modelId: DEFAULT_MODEL_ID, autoKeyword: true, safetyCap: 3,
      simulation: true, plan: [], longSide: 1400, background,
    });
    assert.equal(getJobRow(`background-${background}`)?.background, background);
    assert.equal(toJobView(getJobRow(`background-${background}`)!).background, background);
  }
  createJob({
    id: "job-lanes",
    orderText: "quattro slot",
    targetCount: 4,
    brief: christmas,
    modelId: DEFAULT_MODEL_ID,
    autoKeyword: true,
    safetyCap: 12,
    simulation: false,
    plan: plan.slice(0, 4),
    longSide: 1500,
    generationLanes: 4,
  });
  assert.equal(getJobRow("job-lanes")?.generation_lanes, 4);
  createJob({
    id: "job-lanes-odd",
    orderText: "tre slot",
    targetCount: 4,
    brief: christmas,
    modelId: "modello-sparito",
    autoKeyword: true,
    safetyCap: 12,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1500,
    generationLanes: 3,
  });
  assert.equal(getJobRow("job-lanes-odd")?.generation_lanes, 2);
  createJob({
    id: "job-midjourney",
    orderText: "midjourney series",
    targetCount: 4,
    brief: christmas,
    modelId: MIDJOURNEY_MODEL_ID,
    autoKeyword: true,
    safetyCap: 12,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1500,
    generationLanes: 5,
    midjourney: DEFAULT_MIDJOURNEY_SETTINGS,
  });
  assert.equal(getJobRow("job-midjourney")?.generation_lanes, 5);
  assert.match(getJobRow("job-midjourney")?.mj_json ?? "", /"version":"8.2"/);
  createJob({
    id: "job-midjourney-odd",
    orderText: "midjourney odd",
    targetCount: 4,
    brief: christmas,
    modelId: MIDJOURNEY_MODEL_ID,
    autoKeyword: true,
    safetyCap: 12,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1500,
    generationLanes: 9,
  });
  assert.equal(getJobRow("job-midjourney-odd")?.generation_lanes, 5);

  const serial = await driveMidjourneyJobs({
    targetCount: 3,
    safetyCap: 40,
    jobCap: 1,
    maxKeep: 2,
    nextSeries: (() => {
      let n = 0;
      return async () => {
        n += 1;
        if (n === 1) {
          return {
            kind: "images" as const,
            images: [
              { id: "s1-a", defect: true, score: 99 },
              { id: "s1-b", defect: true, score: 98 },
              { id: "s1-c", defect: true, score: 97 },
              { id: "s1-d", defect: true, score: 96 },
            ],
          };
        }
        if (n === 2) {
          return {
            kind: "images" as const,
            images: [
              { id: "s2-low", defect: false, score: 10 },
              { id: "s2-top", defect: false, score: 90 },
              { id: "s2-mid", defect: false, score: 40 },
              { id: "s2-bad", defect: true, score: 100 },
            ],
          };
        }
        return {
          kind: "images" as const,
          images: [
            { id: "s3-only", defect: false, score: 70 },
            { id: "s3-bad", defect: true, score: 5 },
            { id: "s3-bad-2", defect: true, score: 4 },
            { id: "s3-bad-3", defect: true, score: 3 },
          ],
        };
      };
    })(),
  });
  assert.deepEqual(serial.keptIds, ["s2-top", "s2-mid", "s3-only"]);
  assert.equal(serial.peakInFlight, 1);
  assert.equal(serial.jobsStarted, 3);
  assert.equal(MJ_IMAGES_PER_JOB, 4);

  let activeJobs = 0;
  let peakJobs = 0;
  const waiting: Array<() => void> = [];
  let seriesNumber = 0;
  const concurrent = driveMidjourneyJobs({
    targetCount: 3,
    safetyCap: 80,
    jobCap: 2,
    maxKeep: 1,
    nextSeries: () => {
      activeJobs += 1;
      peakJobs = Math.max(peakJobs, activeJobs);
      seriesNumber += 1;
      const series = seriesNumber;
      return new Promise((resolve) => {
        waiting.push(() => {
          activeJobs -= 1;
          resolve({
            kind: "images",
            images: [
              { id: `${series}-keep`, defect: false, score: 80 },
              { id: `${series}-lower`, defect: false, score: 20 },
              { id: `${series}-bad`, defect: true, score: 100 },
              { id: `${series}-bad-2`, defect: true, score: 90 },
            ],
          });
        });
      });
    },
  });
  const waitForJobs = async (count: number) => {
    const start = Date.now();
    while (waiting.length < count) {
      if (Date.now() - start > 2000) throw new Error(`expected ${count} in-flight jobs`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await waitForJobs(2);
  assert.equal(waiting.length, 2);
  assert.equal(peakJobs, 2);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(waiting.length, 2);
  waiting.shift()?.();
  await waitForJobs(2);
  assert.equal(peakJobs, 2);
  let concurrentResult: Awaited<typeof concurrent> | null = null;
  for (let turn = 0; turn < 20 && !concurrentResult; turn += 1) {
    while (waiting.length > 0) waiting.shift()?.();
    concurrentResult = await Promise.race([
      concurrent.then((value) => value),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 10)),
    ]);
  }
  if (!concurrentResult) throw new Error("Midjourney concurrency driver did not finish");
  assert.equal(concurrentResult.peakInFlight, 2);
  assert.equal(peakJobs, 2);
  assert.equal(concurrentResult.keptIds.length, 3);
  assert.deepEqual(concurrentResult.keptIds, ["1-keep", "2-keep", "3-keep"]);

  const capped = await driveMidjourneyJobs({
    targetCount: 10,
    safetyCap: 4,
    jobCap: 5,
    maxKeep: 2,
    nextSeries: async () => ({
      kind: "images" as const,
      images: [
        { id: "x1", defect: true, score: 1 },
        { id: "x2", defect: true, score: 1 },
        { id: "x3", defect: true, score: 1 },
        { id: "x4", defect: true, score: 1 },
      ],
    }),
  });
  assert.equal(capped.jobsStarted, 1);
  assert.deepEqual(capped.keptIds, []);
  assert.match(capped.error ?? "", /safety limit reached/);
  // Replay the reported five-keep batch: three initial jobs produce 0 + 2 + 2.
  const replayFiveKeepBatch = async (safetyCap: number) => {
    let series = 0;
    return driveMidjourneyJobs({ targetCount: 5, safetyCap, jobCap: 5, maxKeep: 2,
      nextSeries: async () => {
        const n = ++series;
        return { kind: "images", images: Array.from({ length: 4 }, (_, index) => ({
          id: `five-${n}-${index}`, defect: index >= (n === 1 ? 0 : n === 4 ? 1 : 2), score: 100 - index,
        })) };
      },
    });
  };
  const insufficientBudget = await replayFiveKeepBatch(15);
  assert.equal(insufficientBudget.jobsStarted, 3);
  assert.equal(insufficientBudget.keptIds.length, 4);
  assert.match(insufficientBudget.error ?? "", /4\/5 kept after 12\/15/);
  const correctedBudget = await replayFiveKeepBatch(midjourneyAttemptBudget(5, 2));
  assert.equal(correctedBudget.jobsStarted, 4);
  assert.equal(correctedBudget.keptIds.length, 5);
  assert.equal(correctedBudget.error, null);
  let uncheckedSettled = false;
  const unavailableJudge = await driveMidjourneyJobs({
    targetCount: 10, safetyCap: 80, jobCap: 1, maxKeep: 2,
    nextSeries: async () => ({
      kind: "images", error: QA_ERROR_REASON,
      images: Array.from({ length: 4 }, (_, index) => ({ id: `unchecked-${index}`, defect: true, score: 0 })),
    }),
    onSettled: (images, chosen) => {
      uncheckedSettled = true;
      assert.equal(images.length, 4);
      assert.deepEqual(chosen, []);
    },
  });
  assert.equal(uncheckedSettled, true);
  assert.equal(unavailableJudge.jobsStarted, 1);
  assert.deepEqual(unavailableJudge.keptIds, []);
  assert.equal(unavailableJudge.error, QA_ERROR_REASON);
  const partiallyVerified = await driveMidjourneyJobs({
    targetCount: 10, safetyCap: 80, jobCap: 1, maxKeep: 2,
    nextSeries: async () => ({ kind: "images", error: QA_ERROR_REASON, images: [
      { id: "verified-1", defect: false, score: 90 },
      { id: "verified-2", defect: false, score: 80 },
      { id: "qa-failed-1", defect: true, score: 0 },
      { id: "qa-failed-2", defect: true, score: 0 },
    ] }),
  });
  assert.equal(partiallyVerified.jobsStarted, 1);
  assert.deepEqual(partiallyVerified.keptIds, ["verified-1", "verified-2"]);
  assert.equal(partiallyVerified.error, QA_ERROR_REASON);

  // Pending series include slow judging: finishing a fast series must not spend
  // another MJ job when the outstanding series can still fill the target.
  const verifyReservations = async (maxKeep: number, initialKept: number, rejectFirst: boolean) => {
    let started = 0;
    const releases: Array<(clean: number) => void> = [];
    const selectionSizes: number[] = [];
    const run = driveMidjourneyJobs({
      targetCount: 10,
      safetyCap: 80,
      jobCap: 5,
      maxKeep,
      initialKept,
      nextSeries: () => {
        const series = ++started;
        return new Promise((resolve) => releases.push((clean) => resolve({
          kind: "images",
          images: Array.from({ length: 4 }, (_, index) => ({
            id: `reserved-${series}-${index}`, defect: index >= clean, score: 100 - index,
          })),
        })));
      },
      onSettled: (_images, chosen) => selectionSizes.push(chosen.length),
    });
    const initialJobs = Math.min(5, Math.ceil((10 - initialKept) / maxKeep));
    assert.equal(started, initialJobs);
    // Let the first job finish; all others are still waiting on the judge.
    releases.shift()?.(rejectFirst ? 0 : maxKeep);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const replacement = rejectFirst ? 1 : 0;
    assert.equal(started, initialJobs + replacement);
    while (releases.length > 0) {
      releases.shift()?.(maxKeep);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const result = await run;
    assert.equal(initialKept + result.keptIds.length, 10);
    assert.equal(result.jobsStarted, initialJobs + replacement);
    assert.equal(selectionSizes.every((size) => size <= maxKeep), true);
    return result;
  };
  assert.equal((await verifyReservations(2, 0, false)).jobsStarted, 5);
  assert.equal((await verifyReservations(2, 0, true)).jobsStarted, 6);
  assert.equal((await verifyReservations(4, 0, false)).jobsStarted, 3);
  assert.equal((await verifyReservations(2, 8, false)).jobsStarted, 1);
  assert.equal(toJobView(getJobRow("job-lanes-odd")!).cullingMode, "auto");
  createJob({
    id: "job-manual",
    orderText: "manual review",
    targetCount: 20,
    brief: christmas,
    modelId: DEFAULT_MODEL_ID,
    autoKeyword: true,
    safetyCap: 60,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1500,
    generationLanes: 10,
    cullingMode: "manual",
  });
  assert.equal(getJobRow("job-manual")?.generation_lanes, 10);
  assert.equal(getJobRow("job-manual")?.culling_mode, "manual");
  assert.equal(toJobView(getJobRow("job-manual")!).cullingMode, "manual");
  assert.equal(getJobRow("job-lanes-odd")?.model_id, "modello-sparito");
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
  const beforeKept = getJobRow(jobId)?.kept_count ?? 0;
  insertImage({
    id: "img-parser-miss",
    jobId,
    slotIndex: 1,
    prompt: "a quiet market stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: "jobs/job-long-side/img-parser-miss.jpg",
    verdict: "reject",
    verdictSource: "qa",
    reason: "Cernita non riuscita: Verdetto incompleto",
    cullDefects: [{ id: "anatomia", title: "Anatomia umana", reason: "Cernita non riuscita: Verdetto incompleto" }],
  });
  insertImage({
    id: "img-real-reject",
    jobId,
    slotIndex: 2,
    prompt: "a quiet market stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: "jobs/job-long-side/img-real-reject.jpg",
    verdict: "reject",
    verdictSource: "qa",
    reason: "La mano ha sei dita.",
    cullDefects: [{ id: "anatomia", title: "Anatomia umana", reason: "La mano ha sei dita." }],
  });
  assert.equal(healParserMisses(jobId), 1);
  assert.equal(getImageRow("img-parser-miss")?.verdict, "error");
  assert.equal(getImageRow("img-parser-miss")?.reason, QA_ERROR_REASON);
  assert.equal(getImageRow("img-parser-miss")?.cull_json ?? null, null);
  assert.equal(getImageRow("img-real-reject")?.verdict, "reject");
  assert.equal(getImageRow("img-real-reject")?.reason, "La mano ha sei dita.");
  const storedDefects = JSON.parse(getImageRow("img-real-reject")?.cull_json ?? "[]") as { id: string }[];
  assert.equal(storedDefects[0]?.id, "anatomia");
  assert.equal(
    toJobView(getJobRow(jobId)!).images.find((image) => image.id === "img-real-reject")?.cullDefects[0]?.title,
    "Anatomia umana",
  );
  assert.equal(getJobRow(jobId)?.kept_count, beforeKept);
  assert.equal(healParserMisses(jobId), 0);

  const pendingJob = "job-pending-qa";
  createJob({
    id: pendingJob,
    orderText: "pending judge",
    targetCount: 2,
    brief: christmas,
    modelId: DEFAULT_MODEL_ID,
    autoKeyword: true,
    safetyCap: 6,
    simulation: false,
    plan: plan.slice(0, 2),
    longSide: 1200,
    generationLanes: 10,
    outputFolder: dir,
    upscaleEnabled: false,
  });
  insertImage({
    id: "img-pending-keep",
    jobId: pendingJob,
    slotIndex: 0,
    prompt: "a quiet market stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: "jobs/job-pending-qa/keep.jpg",
    verdict: "pending",
    verdictSource: "pending",
    reason: JUDGING_REASON,
  });
  assert.equal(getJobRow(pendingJob)?.attempt_count, 1);
  assert.equal(getJobRow(pendingJob)?.kept_count, 0);
  assert.equal(getImageRow("img-pending-keep")?.verdict, "pending");
  assert.equal(settlePendingVerdict("img-pending-keep", { verdict: "keep", reason: "No problem found." }), true);
  assert.equal(getImageRow("img-pending-keep")?.verdict, "keep");
  assert.equal(getImageRow("img-pending-keep")?.verdict_source, "qa");
  assert.equal(getJobRow(pendingJob)?.kept_count, 1);
  assert.equal(settlePendingVerdict("img-pending-keep", { verdict: "reject", reason: "too late" }), false);
  insertImage({
    id: "img-pending-reject",
    jobId: pendingJob,
    slotIndex: 1,
    prompt: "a second market stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: "jobs/job-pending-qa/reject.jpg",
    verdict: "pending",
    verdictSource: "pending",
    reason: JUDGING_REASON,
  });
  assert.equal(getJobRow(pendingJob)?.kept_count, 1);
  assert.equal(settlePendingVerdict("img-pending-reject", { verdict: "reject", reason: "The bowl has no support." }), true);
  assert.equal(getImageRow("img-pending-reject")?.verdict, "reject");
  assert.equal(getJobRow(pendingJob)?.kept_count, 1);
  assert.equal(getJobRow(pendingJob)?.attempt_count, 2);
  insertImage({
    id: "img-qa-unavailable", jobId: pendingJob, slotIndex: 2,
    prompt: "a market stall", style: "photo", requestedRatio: "3:2", generateRatio: "3:2",
    cropped: false, fileRel: "jobs/job-pending-qa/unavailable.jpg", verdict: "pending", verdictSource: "pending", reason: JUDGING_REASON,
  });
  settlePendingVerdict("img-qa-unavailable", { verdict: "keep", verdictSource: "qa", reason: QA_ERROR_REASON });
  const unverified = toJobView(getJobRow(pendingJob)!).images.find((image) => image.id === "img-qa-unavailable")!;
  assert.equal(unverified.verdict, "error");
  assert.equal(unverified.verdictSource, "qa");
  assert.equal(unverified.reason, QA_ERROR_REASON);
  assert.equal(unverified.agencyReady, false);
  assert.equal(unverified.title, null);
  assert.equal(getJobRow(pendingJob)?.kept_count, 1);

  const stopFolder = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-export-"));
  const stopJob = "job-stop-export";
  createJob({
    id: stopJob,
    orderText: "stop export",
    targetCount: 4,
    brief: christmas,
    modelId: DEFAULT_MODEL_ID,
    autoKeyword: true,
    safetyCap: 12,
    simulation: false,
    plan: plan.slice(0, 2),
    longSide: 1200,
    generationLanes: 4,
    outputFolder: stopFolder,
    upscaleEnabled: false,
  });
  const stopRel = path.join("jobs", stopJob, "kept.jpg");
  fs.mkdirSync(path.dirname(path.join(dir, stopRel)), { recursive: true });
  fs.writeFileSync(path.join(dir, stopRel), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  insertImage({
    id: "img-stop-keep",
    jobId: stopJob,
    slotIndex: 0,
    prompt: "a kept stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: stopRel,
    verdict: "keep",
    verdictSource: "qa",
    reason: "No problem found.",
  });
  saveImageKeywords("img-stop-keep", {
    title: "Market stall",
    description: "A quiet market stall.",
    keywords: ["market", "stall"],
  });
  insertImage({
    id: "img-stop-pending",
    jobId: stopJob,
    slotIndex: 1,
    prompt: "still judging",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: stopRel,
    verdict: "pending",
    verdictSource: "pending",
    reason: JUDGING_REASON,
  });
  await requestStop(stopJob);
  assert.equal(getJobRow(stopJob)?.status, "stopped");
  assert.equal(getImageRow("img-stop-pending")?.verdict, "error");
  assert.equal(getImageRow("img-stop-pending")?.reason, STOPPED_QA_REASON);
  assert.equal(getJobRow(stopJob)?.kept_count, 1);
  const exported = getImageRow("img-stop-keep")?.export_path ?? "";
  assert.equal(fs.existsSync(exported), true);
  assert.equal(path.dirname(exported), stopFolder);
  const stopCsv = fs.readFileSync(path.join(stopFolder, "genesis-keywords.csv"), "utf8");
  assert.match(stopCsv, /Market stall/);
  assert.match(stopCsv, /001-market-stall\.jpg/);

  {
    const originalFetch = globalThis.fetch;
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "offline-resume-test";
    let generated = 0;
    let lastImageRequest: unknown;
    let judged = 0;
    let recoverAsKeep = false;
    try {
      globalThis.fetch = async (url, init) => {
        const endpoint = String(url);
        if (endpoint.endsWith("/key")) return Response.json({ data: { limit_remaining: 1 } });
        if (endpoint.endsWith("/images")) {
          generated += 1;
          const body = JSON.parse(String(init?.body));
          assert.equal(Object.hasOwn(body, "resolution"), false, "Always use the OpenRouter model's native resolution");
          lastImageRequest = body;
          return Response.json({ data: [{ b64_json: blue.toString("base64") }] });
        }
        if (endpoint.endsWith("/chat/completions")) {
          judged += 1;
          return Response.json({ id: `stop-resume-judge-${judged}`, usage: { cost: 0.01 }, choices: [{ message: { content: JSON.stringify(recoverAsKeep ? { decision:"keep", defect:"none", reason:"No problem found." } : { decision: "reject", defect: "integrity", reason: "Two objects are visibly fused.", score: 0 }) } }] });
        }
        throw new Error(`Unexpected test request: ${endpoint}`);
      };
      assert.deepEqual(await generateImage({ modelId: DEFAULT_MODEL_ID, aspectRatio: "1:1", prompt: "A mug" }), blue);
      assert.deepEqual(await generateImage({ modelId: "microsoft/mai-image-2.7-flash", aspectRatio: "3:2", prompt: "A mug" }), blue);
      assert.deepEqual(lastImageRequest, { model: "microsoft/mai-image-2.7-flash", prompt: "A mug", aspect_ratio: "3:2", n: 1 });
      generated = 0;
      const id = "job-stop-judge-resume";
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-stop-judge-"));
      createJob({ id, orderText: "A red mug", targetCount: 2, brief: { ...christmas, themeEn: "A red mug", notes: ["A red mug"] },
        modelId: DEFAULT_MODEL_ID, autoKeyword: true, safetyCap: 4, simulation: false, outputFolder: folder,
        plan: plan.slice(0, 3).map((entry) => ({ ...entry, prompt: "A red mug", variety: 0 })), longSide: 0, cullingMode: "manual", upscaleEnabled: false });
      const relative = path.join("jobs", id, "red.jpg");
      fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
      fs.writeFileSync(path.join(dir, relative), red);
      for (const [index, source] of ["generation", "override"].entries()) {
        insertImage({ id: `${id}-${index}`, jobId: id, slotIndex: index, prompt: "a red mug", style: "photo", requestedRatio: "1:1", generateRatio: "1:1",
          cropped: false, fileRel: relative, verdict: "keep", verdictSource: source as "generation" | "override", reason: source === "generation" ? "Manual review" : "Kept manually." });
      }
      await requestStop(id);
      assert.equal(toJobView(getJobRow(id)!).canJudgeSaved, true);
      const waitWhileBusy = async () => {
        const deadline = Date.now() + 10000;
        while (batchWorkInProgress(id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(batchWorkInProgress(id), false);
      };
      const judge = await Promise.all([resumeBatch(id, true), resumeBatch(id, true)]);
      assert.deepEqual(judge.map((result) => result.status).sort(), [202, 409]);
      await waitWhileBusy();
      assert.equal(getJobRow(id)!.status, "stopped");
      assert.equal(getImageRow(`${id}-0`)!.verdict, "reject");
      assert.equal(getImageRow(`${id}-1`)!.verdict_source, "override");
      assert.equal(generated, 0, "Judge Saved Images never submits a generation job");
      assert.equal(judged, 1);
      assert.equal(getJobRow(id)!.attempt_count, 2);
      assert.equal((await resumeBatch(id)).status, 202);
      await waitWhileBusy();
      assert.equal(getJobRow(id)!.status, "done");
      assert.equal(getJobRow(id)!.kept_count, 2);
      assert.equal(generated, 1);
      assert.equal(judged, 1, "Resuming a manual batch preserves manual mode for new images");
      for (const status of ["failed", "done"] as const) {
        const imageId = id + "-unjudged-" + status;
        insertImage({ id: imageId, jobId:id, slotIndex:4, prompt:"a red mug", style:"photo", requestedRatio:"1:1", generateRatio:"1:1",
          cropped:false, fileRel:relative, verdict:"error", verdictSource:"qa", reason:QA_TIMEOUT_REASON });
        updateJob(id, { status, error: status === "failed" ? QA_TIMEOUT_REASON : null, pipelineStage:status === "done" ? "done" : "generate" });
        const before: number = judged;
        assert.ok(toJobView(getJobRow(id)!).canJudgeSaved);
        assert.equal((await resumeBatch(id, true)).status, 202);
        await waitWhileBusy();
        assert.equal(getImageRow(imageId)?.verdict, "reject");
        assert.equal(getJobRow(id)?.status, status === "done" ? "done" : "stopped");
        assert.equal(judged, before + 1);
        assert.equal(generated, 1);
        assert.equal(getImageRow(id + "-1")?.verdict_source, "override");
      }
      // Full Resume must consume saved unjudged images before buying another generation.
      const finalId = id + "-last-saved";
      insertImage({ id:finalId, jobId:id, slotIndex:5, fileRel:relative, prompt:"a mug", style:"photo", requestedRatio:"1:1",
        generateRatio:"1:1", cropped:false, verdict:"error", verdictSource:"qa", reason:QA_TIMEOUT_REASON });
      const priorKeeps = getJobRow(id)!.kept_count;
      getDb().prepare("UPDATE jobs SET target_count=kept_count+1,culling_mode='auto' WHERE id=?").run(id);
      updateJob(id, { status:"failed", pipelineStage:"generate", error:QA_TIMEOUT_REASON });
      for (const image of toJobView(getJobRow(id)!).images) {
        saveImageKeywords(image.id, {title:"Mug",description:"A red mug",keywords:["red","mug"]});
      }
      recoverAsKeep = true;
      assert.equal((await resumeBatch(id)).status, 202);
      await waitWhileBusy();
      assert.equal(getJobRow(id)?.kept_count, priorKeeps+1);
      assert.equal(getJobRow(id)?.status, "done");
      assert.equal(generated, 1, "The recovered keep fills the final slot without generating again");
    } finally {
      globalThis.fetch = originalFetch;
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
    }
  }

  const overrideFolder = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-override-"));
  const overrideJob = "job-override-export";
  createJob({
    id: overrideJob,
    orderText: "keep anyway",
    targetCount: 1,
    brief: christmas,
    modelId: DEFAULT_MODEL_ID,
    autoKeyword: true,
    safetyCap: 1,
    simulation: false,
    plan: plan.slice(0, 1),
    longSide: 1200,
    outputFolder: overrideFolder,
    upscaleEnabled: false,
  });
  updateJob(overrideJob, { status: "done", pipelineStage: "done" });
  const overrideRel = path.join("jobs", overrideJob, "late.jpg");
  fs.mkdirSync(path.dirname(path.join(dir, overrideRel)), { recursive: true });
  fs.writeFileSync(path.join(dir, overrideRel), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  insertImage({
    id: "img-override",
    jobId: overrideJob,
    slotIndex: 0,
    prompt: "a rejected stall",
    style: "photo",
    requestedRatio: "3:2",
    generateRatio: "3:2",
    cropped: false,
    fileRel: overrideRel,
    verdict: "reject",
    verdictSource: "qa",
    reason: "The bowl has no support.",
  });
  const overridden = await applyImageOverride(overrideJob, "img-override", "keep", async (_jobId, imageId) => {
    saveImageKeywords(imageId, {
      title: "Late keep",
      description: "Kept after the batch finished.",
      keywords: ["late", "keep"],
    });
  });
  assert.equal(overridden?.images.find((image) => image.id === "img-override")?.verdict, "keep");
  const latePath = getImageRow("img-override")?.export_path ?? "";
  assert.equal(fs.existsSync(latePath), true);
  assert.equal(path.dirname(latePath), overrideFolder);
  const lateCsv = fs.readFileSync(path.join(overrideFolder, "genesis-keywords.csv"), "utf8");
  assert.match(lateCsv, /Late keep/);
  await applyImageOverride(overrideJob, "img-override", "reject");
  assert.equal(fs.existsSync(latePath), false);
  assert.equal(getImageRow("img-override")?.export_path ?? null, null);
  const afterReject = fs.readFileSync(path.join(overrideFolder, "genesis-keywords.csv"), "utf8");
  assert.equal(afterReject.includes("Late keep"), false);
  assert.equal(getJobRow(overrideJob)?.kept_count, 0);

  // Watch metadata and counters while a second keyword request is still pending.
  const liveFolder = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-live-"));
  const liveJob = "job-live-preview";
  createJob({ id: liveJob, orderText: "live delivery", targetCount: 2, brief: christmas,
    modelId: DEFAULT_MODEL_ID, autoKeyword: false, safetyCap: 2, simulation: false,
    plan: plan.slice(0, 2), longSide: 1200, outputFolder: liveFolder, upscaleEnabled: false, cullingMode: "manual" });
  const previews: string[] = [];
  for (const suffix of ["a", "b"]) {
    const imageId = `img-live-${suffix}`;
    const relative = path.join("jobs", liveJob, `${imageId}.jpg`);
    const absolute = path.join(dir, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, red);
    const preview = publishPreview(absolute, liveFolder, liveJob, imageId);
    previews.push(preview);
    assert.throws(() => publishPreview(absolute, liveFolder, liveJob, imageId), /exist/i);
    assert.throws(() => replacePreview(absolute, path.join(liveFolder, "somebody-else.jpg"), liveFolder, liveJob, imageId), /Invalid tracked/);
    insertImage({ id: imageId, jobId: liveJob, slotIndex: suffix === "a" ? 0 : 1,
      prompt: "a stock subject", style: "photo", requestedRatio: "3:2", generateRatio: "3:2", cropped: false,
      fileRel: relative, previewPath: preview, verdict: "keep", verdictSource: "generation", reason: "Manual review" });
    // Model the native file changing when metadata is embedded; preview remains untouched until delivery.
    fs.writeFileSync(absolute, blue);
  }
  updateJob(liveJob, { status: "done", pipelineStage: "generate" });
  assert.equal(batchProgress(toJobView(getJobRow(liveJob)!), null).percent, 25);
  assert.deepEqual(fs.readFileSync(previews[0]), red);
  let firstMetadata!: () => void;
  let releaseSecond!: () => void;
  const firstReady = new Promise<void>((resolve) => { firstMetadata = resolve; });
  const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  const liveDelivery = syncKeptExports(liveJob, async (_id, imageId) => {
    if (imageId.endsWith("b")) await secondGate;
    saveImageKeywords(imageId, { title: `Title ${imageId}`, description: "Stock subject", keywords: ["stock"] });
    if (imageId.endsWith("a")) firstMetadata();
  });
  await firstReady;
  const duringDelivery = toJobView(getJobRow(liveJob)!);
  assert.equal(duringDelivery.keywordStatus, "running");
  assert.equal(duringDelivery.images.filter((image) => image.title).length, 1);
  assert.equal(duringDelivery.images.filter((image) => image.agencyReady).length, 0);
  assert.equal(batchProgress(duringDelivery, null).percent, 38);
  assert.match(batchProgress(duringDelivery, null).stages[3].detail, /^0 \/ 2 saved/);
  releaseSecond();
  await liveDelivery;
  const afterDelivery = toJobView(getJobRow(liveJob)!);
  assert.equal(batchProgress(afterDelivery, null).complete, true);
  assert.equal(batchProgress(afterDelivery, null).percent, 100);
  assert.deepEqual(afterDelivery.images.map((image) => image.exportPath), previews);
  assert.deepEqual(fs.readFileSync(previews[0]), blue);
  assert.equal(fs.readdirSync(liveFolder).filter((name) => name.endsWith(".jpg")).length, 2);
  const target = getJobRow(liveJob)!;
  appendBatchLog(target, "WARN", "Timeout recovered\nBearer confidential-token sk-or-v1-placeholder");
  assert.equal(fs.existsSync(path.join(liveFolder, batchLogName(target))), false);
  const log = downloadableLog(target)!;
  assert.match(log, /AI judge DISABLED/);
  assert.match(log, /\[WARN\].*Timeout recovered/);
  assert.equal(log.includes("confidential-token"), false);
  assert.equal(log.includes("sk-or-v1-placeholder"), false);
  assert.match(log, /Exported image img-live-a/);
  assert.notEqual(batchLogName(target), batchLogName({ ...target, id: "other-batch" }));
  const unavailableDestination = { ...target, id: "log-local-fallback", output_folder: previews[0] };
  appendBatchLog(unavailableDestination, "ERROR", "Destination unavailable");
  assert.match(fs.readFileSync(path.join(dir, "jobs", unavailableDestination.id, batchLogName(unavailableDestination)), "utf8"), /Destination unavailable/);

  insertImage({ id: "legacy-unjudged-keep", jobId: liveJob, slotIndex: 2, prompt: "stock", style: "photo",
    requestedRatio: "3:2", generateRatio: "3:2", cropped: false, fileRel: "missing.jpg",
    verdict: "keep", verdictSource: "qa", reason: QA_TIMEOUT_REASON });
  assert.equal(getImageRow("legacy-unjudged-keep")?.verdict, "error");
  // Emulate an older binary bypassing the new write guard.
  getDb().prepare("UPDATE images SET verdict = 'keep' WHERE id = ?").run("legacy-unjudged-keep");
  updateJob(liveJob, { keptCount: 3 });
  assert.equal(getJobRow(liveJob)?.kept_count, 3);
  assert.equal(healParserMisses(liveJob), 1);
  assert.equal(getJobRow(liveJob)?.kept_count, 2);
  assert.equal(getImageRow("legacy-unjudged-keep")?.verdict, "error");

  // Run the actual MJ batch runner with a fake image provider and mocked APIs.
  // Manual, valid automatic verdicts and persistent technical failures stay distinct.
  {
    const provider = imageProvider("midjourney");
    const originalConfigured = provider.configured;
    const originalSeries = provider.generateSeries;
    const alternateProvider = imageProvider("openrouter");
    const alternateConfigured = alternateProvider.configured;
    const alternateGenerate = alternateProvider.generate;
    alternateProvider.configured = () => true;
    alternateProvider.generate = async () => red;
    const originalFetch = globalThis.fetch;
    const savedEnv = Object.fromEntries(["OPENROUTER_API_KEY", "PHOTOKEYWORDER_API_TOKEN", "LOTTO_MJ_BRIDGE", "LOTTO_MJ_BRIDGE_TOKEN"].map((key) => [key, process.env[key]]));
    process.env.OPENROUTER_API_KEY = "runtime-test-key";
    process.env.PHOTOKEYWORDER_API_TOKEN = "runtime-photo-key";
    delete process.env.LOTTO_MJ_BRIDGE;
    delete process.env.LOTTO_MJ_BRIDGE_TOKEN;
    provider.configured = () => true;
    provider.generateSeries = async () => [red, redder, blue, red];
    try {
      for (const scenario of ["manual", "auto", "technical", "short-budget", "retry-budget", "download-error", "storage-error", "other-model", "argon"] as const) {
        let qaCalls = 0;
        let keywordCalls = 0;
        let seriesCalls = 0;
        const budgetScenario = scenario === "short-budget" || scenario === "retry-budget";
        provider.generateSeries = async (request) => {
          seriesCalls += 1;
          if (scenario === "download-error" || scenario === "storage-error") request.onSubmitted?.(newId);
          if (scenario === "download-error") throw new MidjourneyJobError(newId, "download", "CDN HTTP 403");
          if (scenario === "storage-error") return [red, Buffer.from("not an image"), blue, red];
          return budgetScenario ? Array.from({ length: 4 }, () => seriesCalls === 1 ? red : blue) : [red, redder, blue, red];
        };
        const id = `job-runtime-${scenario}`;
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), `genesis-runtime-${scenario}-`));
        globalThis.fetch = async (url, init) => {
          if (String(url) === "https://openrouter.ai/api/v1/chat/completions") {
            const body = JSON.parse(String(init?.body));
            assert.ok(scenario === "technical" ? [CULL_JUDGES.carbon.model, CULL_JUDGES.astra.model].includes(body.model) : body.model === CULL_JUDGES.carbon.model);
            assert.ok(["low", "medium"].includes(body.reasoning?.effort));
            assert.notEqual(scenario, "manual", "Manual mode must not pretend to run the AI judge");
            qaCalls += 1;
            if (scenario === "technical") return new Response("provider temporarily unavailable", { status: 503 });
            let clean = scenario === "storage-error" || qaCalls === 1;
            if (budgetScenario) {
              const parts = body.messages[1].content as { type: string; image_url?: { url: string } }[];
              const url = parts.find((part) => part.type === "image_url")!.image_url!.url;
              const pixel = await sharp(Buffer.from(url.split(",")[1], "base64")).resize(1, 1).raw().toBuffer();
              clean = pixel[2] > pixel[0];
            }
            const verdict = clean
              ? { decision: "keep", defect: "none", reason: CLEAR_KEEP_REASON, score: 90 }
              : { decision: "reject", defect: "integrity", reason: "Two objects are visibly fused.", score: 0 };
            return Response.json({ choices: [{ message: { content: JSON.stringify(verdict) } }] });
          }
          if (String(url) === "https://api.photokeyworder.ai/v1/images/") {
            keywordCalls += 1;
            assert.equal(getJobRow(id)?.attempt_count, scenario === "retry-budget" ? 16 : scenario === "other-model" ? 1 : 4);
            assert.equal(toJobView(getJobRow(id)!).images.some((image) => image.verdict === "pending"), false,
              "Final delivery must wait until generation and judging finish");
            return Response.json({ success: true, title: "A red mug", description: "A stock mug.", keywords: ["mug", "red"], credits_left: 100 });
          }
          throw new Error(`Unexpected test request: ${url}`);
        };
        const exactBrief = { ...christmas, themeEn: "A red mug", notes: ["A red mug"] };
        createJob({ id, orderText: "A red mug", targetCount: budgetScenario ? 5 : scenario === "manual" || scenario === "storage-error" ? 4 : 1,
          brief: exactBrief, modelId: scenario === "other-model" ? DEFAULT_MODEL_ID : MIDJOURNEY_MODEL_ID, autoKeyword: true,
          judgeModel: scenario === "argon" ? CULL_JUDGES.astra.model : CULL_JUDGES.carbon.model,
          safetyCap: scenario === "retry-budget" ? midjourneyAttemptBudget(5, 2) : scenario === "short-budget" ? 15 : 4, simulation: false,
          plan: Array.from({ length: budgetScenario ? 4 : 1 }, (_, index) => ({ ...plan[0], index, prompt: "A red mug", variety: 0 })), longSide: 0,
          outputFolder: folder, upscaleEnabled: false, cullingMode: scenario === "manual" ? "manual" : "auto",
          midjourney: normalizeMidjourneySettings({ maxKeep: budgetScenario ? 2 : 4 }) });
        kickJob(id);
        const deadline = Date.now() + 10000;
        while (getJobRow(id)?.status === "running" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        const row = getJobRow(id)!;
        assert.notEqual(row.status, "running", `Timed out waiting for ${scenario} test batch`);
        const view = toJobView(row);
        assert.equal(row.judge_model, CULL_JUDGES.carbon.model);
        assert.equal(Object.hasOwn(view, "judgeModel"), false);
        assert.equal(Object.hasOwn(batchDiagnostics(row).batch, "judgeModel"), false);
        assert.ok(downloadableLog(row)?.includes(scenario === "manual" ? "AI judge DISABLED" : "quality check"));
        for (const image of view.images) {
          const stored = getImageRow(image.id);
          if (!stored?.file_rel) continue;
          const nativeMeta = await sharp(path.join(dir, stored.file_rel)).metadata();
          assert.ok(nativeMeta.width! <= 64 && nativeMeta.height! <= 64, "Native generation must not silently resize to 1200px");
        }
        assert.equal(view.images.length, scenario === "retry-budget" ? 16 : scenario === "short-budget" ? 12 : scenario === "download-error" ? 0 : scenario === "other-model" ? 1 : 4);
        if (scenario === "other-model") {
          assert.equal(view.status, "done");
          assert.equal(view.keptCount, 1);
          assert.equal(qaCalls, 1); assert.equal(keywordCalls, 1);
          assert.equal(batchProgress(view, null).complete, true);
          continue;
        }
        if (scenario === "download-error") {
          assert.equal(seriesCalls, 1);
          assert.equal(qaCalls, 0); assert.equal(keywordCalls, 0);
          assert.equal(view.status, "failed");
          assert.match(view.error ?? "", /download failed.*403/);
          continue;
        }
        if (scenario === "storage-error") {
          assert.equal(seriesCalls, 1);
          assert.equal(view.status, "failed");
          assert.equal(view.images.filter((image) => image.verdict === "keep").length, 3);
          assert.equal(view.images.filter((image) => image.verdict === "error").length, 1);
          assert.equal(view.images.filter((image) => image.previewPath && fs.existsSync(image.previewPath)).length, 3);
          assert.equal(keywordCalls, 0);
          assert.match(view.error ?? "", /storage failed/);
          continue;
        }
        if (budgetScenario) {
          assert.equal(view.keptCount, scenario === "retry-budget" ? 5 : 4);
          assert.equal(keywordCalls, scenario === "retry-budget" ? 5 : 0);
          assert.equal(seriesCalls, scenario === "retry-budget" ? 4 : 3);
          assert.equal(view.status, scenario === "retry-budget" ? "done" : "failed");
          assert.equal(batchProgress(view, null).complete, scenario === "retry-budget");
          if (scenario === "short-budget") assert.match(view.error ?? "", /4\/5 kept after 12\/15/);
        } else if (scenario === "manual") {
          assert.equal(qaCalls, 0);
          assert.equal(keywordCalls, 0);
          assert.equal(view.keptCount, 4);
          assert.equal(view.images.every((image) => image.verdictSource === "generation" && imageJudgeLabel(image).startsWith("Not judged")), true);
          assert.equal(view.images.every((image) => !image.agencyReady && !image.exportPath && image.previewPath && fs.existsSync(image.previewPath)), true);
        } else if (scenario === "auto" || scenario === "argon") {
          assert.equal(qaCalls, 4);
          assert.equal(keywordCalls, 1);
          assert.equal(view.keptCount, 1);
          assert.equal(view.images.filter((image) => image.verdict === "reject").length, 3);
          assert.equal(view.images.filter((image) => image.verdict === "keep")[0].verdictSource, "qa");
          assert.equal(fs.readdirSync(folder).filter((name) => name.endsWith(".jpg")).length, 1);
          assert.equal(batchProgress(view, null).complete, true);
        } else {
          assert.equal(qaCalls, 12);
          assert.equal(keywordCalls, 0);
          assert.equal(view.status, "failed");
          assert.equal(view.keptCount, 0);
          assert.equal(view.images.every((image) => image.verdict === "error" && imageJudgeLabel(image) === "Not judged" && !image.exportPath), true);
          assert.match(downloadableLog(row)!, /503/);
        }
      }
      const id = "job-runtime-accepted-credit";
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-runtime-accepted-credit-"));
      const settingsRoute = await import("../src/app/api/settings/route");
      const customKeywords = { ...DEFAULT_KEYWORDING_OPTIONS, minKeywords: 12, maxKeywords: 12,
        titleMode: 2, descriptionLength: 0, compoundKeywords: true, excludeKeywords: "business, generic",
        avoidBrands: false, lowercase: true, convertSpecialChars: true };
      const savedPreferences = await settingsRoute.POST(new Request("http://127.0.0.1/api/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywording: customKeywords }),
      }));
      assert.equal(savedPreferences.status, 200);
      const reopened = await settingsRoute.GET().json();
      assert.deepEqual(reopened.keywording, customKeywords);
      let downloaded = 0;
      let judgments = 0;
      let outOfCredits = true;
      provider.generateSeries = async (request) => {
        assert.equal(request.midjourneyJobId, newId, "Resume must recover the accepted job ID");
        downloaded += 1;
        return [red, redder, blue, red];
      };
      globalThis.fetch = async (url, init) => {
        if (String(url).endsWith("/key")) return Response.json({ data: { limit_remaining: 10 } });
        if (String(url).endsWith("/chat/completions")) {
          judgments += 1;
          if (outOfCredits && judgments > 1) return new Response("Insufficient credits", { status: 402 });
          return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "keep", defect: "none", reason: CLEAR_KEEP_REASON, score: 90 }) } }] });
        }
        if (String(url).includes("/v1/images/")) {
          assert.ok(init?.body instanceof FormData);
          const expected = {
            min_keywords: "12", max_keywords: "12", title_mode: "2", desc_length: "0", compound_keywords: "1",
            keywords_exclude: "business, generic", avoid_brands: "0", lowercase: "1", convert_special_chars: "1",
            disambiguate: "0", gps: "0",
          };
          for (const [field, value] of Object.entries(expected)) assert.equal(init.body.get(field), value, field);
          return Response.json({ success: true, title: "A red mug", description: "A red mug", keywords: ["mug", "red"] });
        }
        throw new Error(`Unexpected test request: ${url}`);
      };
      createJob({ id, orderText: "A red mug", targetCount: 1, brief: { ...christmas, themeEn: "A red mug", notes: ["A red mug"] },
        modelId: MIDJOURNEY_MODEL_ID, autoKeyword: true, safetyCap: 4, simulation: false, plan: [{ ...plan[0], index: 0, prompt: "A red mug", variety: 0 }],
        outputFolder: folder, longSide: 0, upscaleEnabled: false, cullingMode: "auto", keywording: readLocalSettings().keywording,
        midjourney: normalizeMidjourneySettings({ maxKeep: 4 }) });
      rememberMidjourneyJob(id, 0, newId);
      updateJob(id, { status: "failed", error: OPENROUTER_CREDIT_MESSAGE });
      assert.equal(toJobView(getJobRow(id)!).status, "paused", "A legacy credit failure can be resumed");
      assert.equal((await resumeBatch(id)).status, 202);
      const waitForBatch = async () => {
        const deadline = Date.now() + 10000;
        while (getJobRow(id)?.status === "running" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        return toJobView(getJobRow(id)!);
      };
      const paused = await waitForBatch();
      assert.equal(paused.status, "paused");
      assert.equal(paused.images.length, 4);
      assert.equal(paused.attemptCount, 4);
      assert.equal(paused.keptCount, 0);
      assert.equal(downloaded, 1);
      assert.equal(listPendingMidjourneyJobs(id).length, 0);
      assert.equal(paused.images.filter((image) => getImageRow(image.id)?.mj_review_json).length, 1);
      const attemptedBeforeRecharge = judgments;
      outOfCredits = false;
      updateLocalSettings({ keywording: DEFAULT_KEYWORDING_OPTIONS });
      assert.equal((await resumeBatch(id)).status, 202);
      const resumed = await waitForBatch();
      assert.equal(resumed.status, "done");
      assert.equal(resumed.keptCount, 1);
      assert.equal(resumed.attemptCount, 4);
      assert.equal(resumed.images.find(image => image.verdict === "keep")?.title, "A red mug");
      assert.deepEqual(resumed.images.map((image) => image.id).sort(), paused.images.map((image) => image.id).sort());
      assert.equal(judgments - attemptedBeforeRecharge, 3, "Completed Midjourney judgments must be reused after recharge");
      assert.equal(downloaded, 1, "Saved Midjourney files must be reused after recharge");
      for (const [index, issue] of [MJ_SESSION_EXPIRED, MJ_VERIFICATION_REQUIRED].entries()) {
        const recoveryId = `job-runtime-reconnected-${index}`;
        createJob({ id: recoveryId, orderText: "A red mug", targetCount: 1, brief: christmas, modelId: MIDJOURNEY_MODEL_ID,
          autoKeyword: false, safetyCap: 4, simulation: false, plan: [{ ...plan[0], index: 0, prompt: "A red mug" }], longSide: 0,
          cullingMode: "manual", upscaleEnabled: false });
        rememberMidjourneyJob(recoveryId, 0, newId);
        updateJob(recoveryId, { status: "failed", error: issue, pipelineStage: "generate" });
        assert.equal(toJobView(getJobRow(recoveryId)!).canResume, true);
        const earlierDownloads: number = downloaded;
        assert.equal((await resumeBatch(recoveryId)).status, 202);
        const deadline = Date.now() + 10000;
        while (getJobRow(recoveryId)?.status === "running" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(getJobRow(recoveryId)?.status, "done");
        assert.equal(downloaded - earlierDownloads, 1);
        assert.equal(listPendingMidjourneyJobs(recoveryId).length, 0);
      }
    } finally {
      provider.configured = originalConfigured;
      provider.generateSeries = originalSeries;
      alternateProvider.configured = alternateConfigured;
      alternateProvider.generate = alternateGenerate;
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  }

  // The preview endpoint must report missing files instead of throwing a blank 500.
  const imageRoute = await import("../src/app/api/images/[id]/route");
  const availableImage = await imageRoute.GET(new Request("http://127.0.0.1/api/images/img-live-a"), { params: Promise.resolve({ id: "img-live-a" }) });
  assert.equal(availableImage.status, 200);
  assert.equal(availableImage.headers.get("Content-Type"), "image/jpeg");
  const missingImage = await imageRoute.GET(new Request("http://127.0.0.1/api/images/legacy-unjudged-keep"), { params: Promise.resolve({ id: "legacy-unjudged-keep" }) });
  assert.equal(missingImage.status, 404);
  // The batch list can show a real image before a Keep exists, without changing its verdict.
  const thumbnailJob = "job-pending-thumbnail";
  createJob({ id: thumbnailJob, orderText: "thumbnail", targetCount: 1, brief: christmas,
    modelId: MIDJOURNEY_MODEL_ID, autoKeyword: false, safetyCap: 4, simulation: false, plan: [], longSide: 1200 });
  insertImage({ id: "pending-thumbnail", jobId: thumbnailJob, slotIndex: 0, prompt: "stock", style: "photo",
    requestedRatio: "3:2", generateRatio: "3:2", cropped: false, fileRel: "jobs/job-live-preview/img-live-a.jpg",
    verdict: "pending", verdictSource: "pending", reason: JUDGING_REASON });
  const summary = () => listJobSummaries(1000).find((job) => job.id === thumbnailJob)!;
  assert.equal(summary().previewImageId, "pending-thumbnail");
  assert.equal(summary().keptCount, 0);
  settlePendingVerdict("pending-thumbnail", { verdict: "reject", reason: "Visible defect" });
  assert.equal(summary().previewImageId, "pending-thumbnail");
  assert.equal(summary().keptCount, 0);
  setGenerationActivity(thumbnailJob, "downloading");
  assert.equal(toJobView(getJobRow(thumbnailJob)!).generationActivity, "downloading");

  getDb().prepare("UPDATE jobs SET judge_model = NULL WHERE id = ?").run(thumbnailJob);
  assert.equal(Object.hasOwn(toJobView(getJobRow(thumbnailJob)!), "judgeModel"), false);
  const createRoute = await import("../src/app/api/jobs/route");
  const invalidJudge = await createRoute.POST(new Request("http://127.0.0.1/api/jobs", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ judgeModel: "unsupported/judge" }),
  }));
  assert.equal(invalidJudge.status, 400);
  const diagnosticsRoute = await import("../src/app/api/jobs/[id]/diagnostics/route");
  const diagnosticsResponse = await diagnosticsRoute.GET(new Request("http://127.0.0.1/api/jobs/job-live-preview/diagnostics"), { params: Promise.resolve({ id: "job-live-preview" }) });
  assert.equal(diagnosticsResponse.status, 200);
  assert.match(diagnosticsResponse.headers.get("Content-Disposition") ?? "", /attachment; filename="genesis-diagnostics-job-live-preview.json"/);
  assert.equal((await diagnosticsResponse.json()).batch.id, "job-live-preview");
  const report = batchDiagnostics(getJobRow("job-live-preview")!);
  assert.equal(Object.hasOwn(report.app, "defaultQualityJudge"), false);
  assert.equal(report.images.find((image) => image.id === "legacy-unjudged-keep")?.preview.present, false);
  assert.equal(report.images.find((image) => image.id === "img-live-a")?.preview.readable, true);
  assert.equal(JSON.stringify(report).includes("a stock subject"), false, "Diagnostics must not include prompts");

  beginUpscale(jobId, 2, 5);
  assert.deepEqual(toJobView(getJobRow(jobId)!).upscale, { done: 2, total: 5 });
  endUpscale(jobId);
  assert.equal(toJobView(getJobRow(jobId)!).upscale, null);

  const slot = plan.find((item) => item.requestedRatio === "32:9");
  assert.ok(slot);
  const raw = await simulateImage(slot, christmas);
  const fitted = await fitToRatio(raw, "32:9", 1400);
  assert.equal(fitted.cropped, true);
  const ratio = fitted.width / fitted.height;
  assert.ok(Math.abs(ratio - 32 / 9) < 0.02, `ratio ${ratio}`);
  assert.equal(Math.max(fitted.width, fitted.height), 1400);
  assert.ok(Math.max(fitted.width, fitted.height) <= 1500);
  const nativeWide = await fitToRatio(raw, "32:9", 0);
  const rawMeta = await sharp(raw).metadata();
  assert.equal(nativeWide.cropped, true);
  assert.ok(nativeWide.width <= rawMeta.width! && nativeWide.height <= rawMeta.height!);
  assert.ok(Math.abs(nativeWide.width / nativeWide.height - 32 / 9) < 0.02);
  const nativeSmall = await fitToRatio(red, "1:1", 0);
  assert.equal(nativeSmall.width, 64);
  assert.equal(nativeSmall.height, 64);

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
    promptCases: STOCK_THEMES.length * 4 * 3,
    christmas: christmas.ratios,
    crop: { width: fitted.width, height: fitted.height },
    keywords: keywordText,
  });
}

void main();
