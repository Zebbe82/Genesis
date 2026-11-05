import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { exiftool } from "exiftool-vendored";
import { parseOrderLocally, constraintSentences } from "../src/lib/brief";
import { conceptFromKey, conceptOf, conceptsConflict } from "../src/lib/concepts";
import { batchProgress } from "../src/lib/pipeline";
import { buildPlan, localAxes, promptForKeptCount } from "../src/lib/planner";
import { engineFileRel, fitToRatio } from "../src/lib/crop";
import { CULL_MODULES, cullChecklistPrompt } from "../src/lib/cull-checklist";
import { CLEAR_KEEP_REASON, displayedReason, shownCullReason } from "../src/lib/cull-reason";
import { createJob, getImageRow, getJobRow, healParserMisses, insertImage, saveImageAgency, saveImageKeywords, settlePendingVerdict, toJobView, updateJob } from "../src/lib/db";
import { imageProvider, imageProviders } from "../src/lib/providers";
import {
  DEFAULT_MIDJOURNEY_SETTINGS,
  MJ_DEFAULT_JOBS,
  MJ_DEFAULT_MAX_KEEP,
  MJ_DEFAULT_VARIETY,
  MJ_DEFAULT_VERSION,
  MJ_IMAGES_PER_JOB,
  MJ_NOT_CONNECTED,
  MJ_STYLIZE,
  accompanyMidjourneyPrompt,
  driveMidjourneyJobs,
  imageUrlsFromJobStatus,
  normalizeMidjourneySettings,
  requestMidjourneyImages,
  selectSeriesKeeps,
} from "../src/lib/midjourney";
import {
  CULL_MODEL_FALLBACKS,
  CULL_MODEL_PREFERRED,
  CULL_USD_PER_CHECK,
  MAX_TARGET,
  PEOPLE_CULL_CHAIN,
  attemptBudget,
  cullChainFor,
  cullModelLabel,
  DEFAULT_MODEL_ID,
  MIDJOURNEY_MODEL_ID,
  MODELS,
  estimateCost,
  formatUsd,
  generationTier,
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
  IMAGE_FAILOVER_MODELS,
  openRouterCreditMessage,
  outputResolution,
} from "../src/lib/openrouter";
import {
  PHOTOKEYWORDER_CREDIT_MESSAGE,
  PHOTOKEYWORDER_INVALID_KEY,
  PK_RETRY_DELAYS_MS,
  compoundKeywordsValue,
  photoKeyworderAuthFailure,
  shapeKeywords,
} from "../src/lib/photokeyworder";
import { holisticInspectorPrompt, inspectorUserText, interpretReview, juryVerdict, needsPeopleConfirmation, qaEdge, readRankScore, resolveNoPeopleConfirmation, settleReview } from "../src/lib/qa";
import { beginUpscale, currentUpscale, endUpscale } from "../src/lib/upscale-progress";
import { generationBlocker, keywordBlocker } from "../src/lib/preflight";
import { redactSecrets } from "../src/lib/redact";
import { clearSecret, saveSecrets, secretStatus } from "../src/lib/secrets";
import { clampLongSide, explicitAspectRatio } from "../src/lib/ratios";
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
} from "../src/lib/runner";
import {
  agencyExportName,
  publishAgencyJpeg,
  readLocalSettings,
  updateLocalSettings,
} from "../src/lib/settings";
import { simulateImage } from "../src/lib/simulate";
import { ILLUSTRATION_LOCK, parseCreative, stripPhotoLanguage } from "../src/lib/creative";
import { clearSceneMemory, DIRECT_VARIETY, interleaveScenes, rememberedScenes, rememberScenes, SCENE_WRITER_MODELS, scenePlannerSystem, sceneTemperature, shouldPlanFreshScenes, usesExactPrompt } from "../src/lib/scene-plan";
import { SIMILAR_THRESHOLD, visualPrint, visualSimilarity } from "../src/lib/series-similarity";
import { DESTINATION_REQUIRED } from "../src/lib/user-messages";
import { categorySubject, coreSubject, CUSTOM_THEME, lottoSubject, stockBrief, themeChoices, wantsIllustration } from "../src/lib/themes";
import { assembleThemeScenes, enforceSubject, scenesForTheme, twistShare } from "../src/lib/theme-scenes";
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

const wide = previewRatio("google/gemini-2.5-flash-image", "32:9");
assert.equal(wide.generated, "21:9");
assert.equal(wide.far, true);
assert.equal(wide.crop, true);
const fiveTwo = previewRatio("openai/gpt-image-2.5-sunburst", "5:2");
assert.equal(fiveTwo.generated, "21:9");
assert.equal(fiveTwo.far, false);
const square = previewRatio("recraft/recraft-v4.1", "1:1");
assert.equal(square.crop, false);
const kreaWide = previewRatio("krea/krea-2-medium-turbo", "21:9");
assert.equal(kreaWide.generated, "16:9");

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
  CLEAR_KEEP_REASON,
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
const missed = settleReview("non capisco questa risposta");
assert.equal(missed.verdict, "keep");
assert.equal(missed.reason, CLEAR_KEEP_REASON);
assert.equal(missed.defects.length, 0);
assert.equal(/verdetto incompleto|cernita non riuscita/i.test(missed.reason), false);
const checklistPrompt = cullChecklistPrompt();
assert.equal(CULL_MODULES.length, 18);
for (const module of CULL_MODULES) {
  assert.equal(checklistPrompt.includes(module.title), true);
  assert.equal(checklistPrompt.includes(module.body), true);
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

assert.equal(generationTier(getModel(DEFAULT_MODEL_ID)), "1K");
assert.equal(DEFAULT_MODEL_ID, "krea/krea-2-medium-turbo");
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
  assert.match(slot.prompt, /NOT a real-world photograph/);
  assert.match(slot.prompt, /top-down composition/);
  assert.equal(/\bCamera:/.test(slot.prompt), false);
  assert.equal(/\b(golden hour|window light|DSLR|shallow depth of field)\b/i.test(slot.prompt), false);
  assert.match(slot.prompt, /No people/);
  assert.match(slot.prompt, /no gloved hands/i);
  assert.match(slot.prompt, /no human limbs/i);
  assert.match(slot.prompt, /copy space/i);
  assert.equal(/\b(child|children|person|people|family)\b/i.test(slot.prompt.split("No people")[0] ?? ""), false);
}
assert.equal(wantsIllustration(CUSTOM_THEME, "un'illustrazione di un gatto"), true);
const progress = batchProgress(
  {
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
    })),
  },
  null,
);
assert.equal(progress.stages[0]?.detail, "6 / 6 kept — Done");
assert.equal(progress.stages[1]?.detail, "Keywording image 4 of 6...");
assert.equal(progress.stages[2]?.detail, "Upscaling image 2 of 6...");
assert.equal(progress.stages[3]?.detail, "2 / 6 saved to D:\\Stock\\Christmas");
assert.equal(progress.percent, 54);
assert.equal(progress.stepTitle, "Step 2/3: Bulk Keywording (10x)");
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
  assert.equal((slot.prompt.match(/2D flat vector digital illustration/g) ?? []).length >= 2, true);
  assert.match(slot.prompt, /Palette & shading: flat vector colors, crisp graphic outlines, 2D editorial illustration/);
  assert.match(slot.prompt, /no gloved hands/i);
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
assert.equal(/\bbiker\b|tropical beach|laundromat|sticky notes|self-checkout/i.test(quirkyScenes.join("\n")), false);
assert.equal(quirkyScenes.some((scene) => /sunlit morning|rain-streaked|blue-hour|misty dawn|lamp-lit|gallery wall/i.test(scene)), true);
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
assert.equal(leakPrompt.endsWith(ILLUSTRATION_LOCK), true);
const leakMiddle = leakPrompt.slice(ILLUSTRATION_LOCK.length, leakPrompt.length - ILLUSTRATION_LOCK.length);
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
  creative: parseCreative({ visualStyle: "photo", lighting: "dramatic", people: "auto" }),
});
assert.equal(foodPlan.length, 4);
for (const slot of foodPlan) {
  assert.match(slot.prompt, /fresh, healthy, appetizing food — never rotten, spoiled, moldy, or wilted/);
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
const cutVerdict = settleReview('{"keep":');
assert.equal(cutVerdict.verdict, "reject");
assert.equal(cutVerdict.reason.includes("cut off"), true);
const inspector = holisticInspectorPrompt(
  { visualStyle: "illustration", lighting: "auto", framing: "auto", people: "none", copySpace: "auto" },
  "Santa on a motorcycle",
);
assert.match(inspector, /does NOT support its weight/);
assert.match(inspector, /The image is a realistic photograph instead of the requested illustration/);
assert.match(inspector, /Visible person or hand in a No People batch/);
assert.equal(/NEVER reject an image because its scenario is quirky/.test(inspector), false);
assert.match(inspector, /scene_inventory/);
assert.match(inspector, /physical_and_anatomical_check/);
assert.ok(inspector.indexOf("scene_inventory") < inspector.indexOf('"keep"'));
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
assert.match(inspector, /"keep":false/);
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
assert.equal(getModel("recraft/recraft-v4.1")?.role, "photo");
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
assert.match(directPlan[0]?.prompt ?? "", /No people/);
assert.match(directPlan[0]?.prompt ?? "", /copy space/i);
assert.equal(getModel("openai/gpt-image-2.5-sunburst")?.usdPerImage, 0.009);
assert.equal(getModel("krea/krea-2-medium-turbo")?.usdPerImage, 0.015);
assert.equal(generationTier(getModel("krea/krea-2-medium-turbo")), "1K");
assert.equal(getModel("qwen/qwen-image-2.1-turbo")?.usdPerImage, 0.018);
assert.equal(generationTier(getModel("qwen/qwen-image-2.1-turbo")), "2K");
assert.equal(getModel("qwen/qwen-image-3")?.usdPerImage, 0.03);
assert.equal(generationTier(getModel("qwen/qwen-image-3")), "2K");
assert.equal(generationTier(getModel("bytedance-seed/seedream-5-0-lite")), "2K");
assert.equal(generationTier(getModel("sourceful/riverflow-v2.5-fast")), undefined);
assert.equal(generationTier(getModel("x-ai/grok-imagine-image-2.0")), undefined);
assert.equal(getModel("google/gemini-2.5-flash-image")?.name, "Nano Banana");
assert.equal(getModel("google/gemini-2.5-flash-image")?.usdPerImage, 0.039);
assert.equal(getModel("google/gemini-2.5-flash-image")?.priceIsEstimate, true);
assert.equal(getModel("google/gemini-3.1-flash-image")?.name, "Nano Banana 2");
assert.deepEqual(getModel("krea/krea-2-medium-turbo")?.aspectRatios, [
  "1:1",
  "4:3",
  "3:2",
  "16:9",
  "4:5",
  "2:3",
  "9:16",
]);
assert.equal(MAX_TARGET, 1000);
assert.equal(attemptBudget(1), 11);
assert.equal(attemptBudget(25), 75);
assert.equal(attemptBudget(500), 1500);
assert.deepEqual([...cullChainFor("auto")], [
  "google/gemini-4-argon",
  "google/gemini-3.8-flash",
  "qwen/qwen3-vl-235b-a22b-instruct",
  "openai/gpt-5.4-mini",
  "openai/gpt-5.6-luna",
  "anthropic/claude-haiku-5.5",
]);
assert.deepEqual([...cullChainFor("with")], [...cullChainFor("auto")]);
assert.deepEqual([...cullChainFor("with_people")], [...cullChainFor("auto")]);
assert.deepEqual([...cullChainFor("none")], [...cullChainFor("auto")]);
assert.deepEqual([...cullChainFor("no_people")], [...cullChainFor("none")]);
assert.equal(cullModelLabel("auto"), "Gemini 4 Argon");
assert.equal(cullModelLabel("none"), "Gemini 4 Argon");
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
assert.equal(CULL_MODEL_PREFERRED, "google/gemini-4-argon");
assert.deepEqual([...CULL_MODEL_FALLBACKS], [
  "google/gemini-3.8-flash",
  "qwen/qwen3-vl-235b-a22b-instruct",
  "openai/gpt-5.4-mini",
  "openai/gpt-5.6-luna",
  "anthropic/claude-haiku-5.5",
]);
assert.equal(CULL_USD_PER_CHECK, 0.005);
assert.equal(displayedReason({ verdict: "keep", verdictSource: "generation", reason: "Ready for review." }), "Manual review");
assert.equal(MODELS.length, 11);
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
assert.equal(stockPrompt, "A red cup on a table. --ar 3:2 --v 8.2 --style raw --s 50 --c 5 --fast");
assert.equal(stockPrompt.includes("--video"), false);
assert.equal(stockPrompt.includes("--bs"), false);
assert.equal(stockPrompt.includes("--weird"), false);
const changed = accompanyMidjourneyPrompt("A red cup.", normalizeMidjourneySettings({ version: "7", stylize: "high", weird: 20, variety: 0, raw: false, hd: true, speed: "relax", maxKeep: 4 }), "16:9");
assert.equal(changed, "A red cup. --ar 16:9 --v 7 --s 250 --w 20 --relax --q 2");
assert.equal(changed.includes("--style raw"), false);
assert.equal(changed.includes("--c "), false);
const legacyHd = accompanyMidjourneyPrompt("A cup.", normalizeMidjourneySettings({ version: "5.2", hd: true, raw: false, variety: 0, weird: 0 }), "1:1");
assert.equal(legacyHd.includes("--hd"), true);
assert.equal(legacyHd.includes("--q 2"), false);

const mjLogic = createRequire(import.meta.url)("../desktop/midjourney-logic.js") as {
  CHROME_UA: string;
  LOGIN_BANNER: string;
  SUBMIT_GAP_MS: number;
  PAGE_PROBE: string;
  classifySession: (input: { cookies?: Array<string | { name: string }>; page?: { url?: string; title?: string; prompt?: boolean; avatar?: boolean; userId?: string; signIn?: boolean } | null }) => { connected: boolean; ready: boolean };
  createJobBook: () => { ids: string[]; jobs: Record<string, { urls: Record<string, string>; state: string; prompt?: string }> };
  createSubmitLock: (gapMs?: number) => { run: <T>(task: () => Promise<T>) => Promise<T> };
  ingest: (book: { ids: string[]; jobs: Record<string, { urls: Record<string, string>; state: string }> }, text: string) => { ids: string[] };
  newJobIds: (before: readonly string[], seen: readonly string[]) => string[];
  claimNewJob: (options: { known?: readonly string[]; claimed?: readonly string[]; book: { ids: string[]; jobs: Record<string, { prompt?: string }> }; prompt?: string }) => string;
  imageCandidates: (jobId: string, hinted?: readonly string[]) => string[][];
  fullImageUrls: (jobId: string) => string[];
  isFullImageUrl: (url: string) => boolean;
  isJobDone: (job: { urls?: Record<string, string>; state?: string } | null) => boolean;
  looksLikeGate: (url: string, title: string) => boolean;
};
assert.equal(mjLogic.CHROME_UA.includes("Electron"), false);
assert.equal(mjLogic.CHROME_UA.includes("Chrome/"), true);
assert.equal(mjLogic.SUBMIT_GAP_MS, 1500);
assert.match(mjLogic.LOGIN_BANNER, /Fai il login su Midjourney/);
assert.match(mjLogic.LOGIN_BANNER, /si chiuderà da sola/);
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
assert.equal(mjLogic.isFullImageUrl("https://cdn.midjourney.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/0_0.jpeg"), true);
assert.equal(mjLogic.isFullImageUrl("https://cdn.midjourney.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/grid.png"), false);
assert.equal(mjLogic.isFullImageUrl("https://cdn.midjourney.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/0_0_640_N.webp"), true);
assert.equal(mjLogic.isFullImageUrl("https://cdn.midjourney.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/0_0_2048_N.webp"), true);
const oldId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const newId = "11111111-2222-3333-4444-555555555555";
const book = mjLogic.createJobBook();
mjLogic.ingest(book, JSON.stringify({ job_id: oldId, current_status: "completed", image: `https://cdn.midjourney.com/${oldId}/0_0.jpeg` }));
const before = book.ids.slice();
mjLogic.ingest(
  book,
  JSON.stringify({
    id: newId,
    status: "completed",
    files: [0, 1, 2, 3].map((index) => `https://cdn.midjourney.com/${newId}/0_${index}.jpeg`),
  }),
);
assert.deepEqual(mjLogic.newJobIds(before, book.ids), [newId]);
assert.equal(mjLogic.isJobDone(book.jobs[newId]), true);
const noise = "99999999-9999-9999-9999-999999999999";
const jobA = "aaaaaaaa-1111-2222-3333-444444444444";
const jobB = "bbbbbbbb-1111-2222-3333-444444444444";
const multi = mjLogic.createJobBook();
mjLogic.ingest(
  multi,
  JSON.stringify({
    user_id: noise,
    analytics: noise,
    jobs: [
      {
        id: jobA,
        current_status: "completed",
        prompt: "red cup on a wooden table",
        image_paths: [`https://cdn.midjourney.com/${jobA}/0_0_640_N.webp`],
      },
      { id: jobB, event_type: "running", full_command: "blue mug on a windowsill" },
    ],
  }),
);
assert.equal(multi.ids.includes(noise), false);
assert.equal(multi.jobs[jobA].state, "completed");
assert.match(multi.jobs[jobA].urls["0"], /640_N/);
assert.equal(multi.jobs[jobB].state, "running");
assert.equal(mjLogic.isJobDone(multi.jobs[jobA]), false);
assert.equal(mjLogic.claimNewJob({ known: [], claimed: [], book: multi, prompt: "blue mug on a windowsill --ar 3:2" }), jobB);
assert.equal(mjLogic.claimNewJob({ known: [jobB], claimed: [jobB], book: multi, prompt: "red cup on a wooden table" }), jobA);
const sized = mjLogic.imageCandidates(jobA, [`https://cdn.midjourney.com/${jobA}/0_0_640_N.webp`]);
assert.equal(sized[0][0], `https://cdn.midjourney.com/${jobA}/0_0.jpeg`);
assert.ok(sized[0].indexOf(`https://cdn.midjourney.com/${jobA}/0_0_2048_N.webp`) < sized[0].indexOf(`https://cdn.midjourney.com/${jobA}/0_0_640_N.webp`));
assert.deepEqual(mjLogic.fullImageUrls(newId), [0, 1, 2, 3].map((index) => `https://cdn.midjourney.com/${newId}/0_${index}.jpeg`));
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
assert.deepEqual(
  imageUrlsFromJobStatus(
    {
      images: [
        "https://cdn.midjourney.com/job123456/0_2.png",
        "https://cdn.midjourney.com/job123456/grid.png",
        "https://cdn.midjourney.com/job123456/0_0.png?token=1",
        "https://cdn.midjourney.com/job123456/0_1.webp",
        "https://cdn.midjourney.com/job123456/0_3.jpg",
        "https://cdn.midjourney.com/job123456/video.mp4",
      ],
    },
    "job123456",
  ),
  [
    "https://cdn.midjourney.com/job123456/0_0.png?token=1",
    "https://cdn.midjourney.com/job123456/0_1.webp",
    "https://cdn.midjourney.com/job123456/0_2.png",
    "https://cdn.midjourney.com/job123456/0_3.jpg",
  ],
);
assert.deepEqual(imageUrlsFromJobStatus({ preview: "https://cdn.midjourney.com/job123456/grid.png" }, "job123456"), [
  "https://cdn.midjourney.com/job123456/0_0.jpeg",
  "https://cdn.midjourney.com/job123456/0_1.jpeg",
  "https://cdn.midjourney.com/job123456/0_2.jpeg",
  "https://cdn.midjourney.com/job123456/0_3.jpeg",
]);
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
for (let index = 1; index < MODELS.length; index += 1) {
  assert.ok((MODELS[index - 1]?.usdPerImage ?? 0) <= (MODELS[index]?.usdPerImage ?? 0));
}
for (const model of MODELS) {
  assert.equal(model.aspectRatios.includes("auto"), false);
  assert.equal(model.aspectRatios.some((ratio) => ratio.includes(".")), false);
  assert.ok(model.speed === "Fast" || model.speed === "Medium" || model.speed === "Slow");
  const tier = generationTier(model);
  if (tier) assert.match(tier, /^(1K|2K|4K)$/);
}
for (const id of IMAGE_FAILOVER_MODELS) {
  assert.ok(getModel(id), id);
}
assert.equal(formatUsd(0.009), "$0.009");
assert.equal(formatUsd(0.015), "$0.015");
assert.equal(formatUsd(0.03), "$0.030");
assert.equal(formatUsd(0.06), "$0.060");
assert.equal(formatUsd(0.069), "$0.069");
assert.equal(formatUsd(0.039), "$0.039");
assert.equal(formatUsd(0.005), "$0.005");
assert.equal(
  modelMenuLabel(getModel("krea/krea-2-medium-turbo")!),
  "Krea 2 Medium Turbo · Fast · ~$0.015",
);
assert.equal(
  modelMenuLabel(getModel("qwen/qwen-image-2.1-turbo")!),
  "Qwen Image 2.1 Turbo · Fast · $0.018",
);
assert.equal(
  modelMenuLabel(getModel("google/gemini-2.5-flash-image")!),
  "Nano Banana · Fast · ~$0.039",
);
assert.equal(
  modelMenuLabel(getModel("microsoft/mai-image-2.6")!),
  "Microsoft MAI-Image 2.6 · Slow · ~$0.039",
);
const kreaCost = estimateCost(DEFAULT_MODEL_ID, 25);
assert.equal(kreaCost.perImage, 0.015);
assert.equal(kreaCost.usd, 25 * 3 * 0.015);
assert.equal(kreaCost.cullPerCheck, 0.005);
assert.equal(estimateCost("google/gemini-2.5-flash-image", 10).perImage, 0.039);
assert.equal(outputResolution("1K"), "1K");
assert.equal(outputResolution("2K"), "2K");
assert.equal(outputResolution("4K"), "4K");
assert.throws(() => outputResolution("1.5K"));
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
  rememberScenes("harbor christmas", ["lanterns along a christmas harbor at dusk"]);
  const memoryFile = path.join(dir, "scene-memory.json");
  const storedMemory = JSON.parse(fs.readFileSync(memoryFile, "utf8")) as { scene: string }[];
  assert.equal(storedMemory.some((item) => /harbor/i.test(item.scene)), true);
  assert.equal(rememberedScenes("harbor christmas").some((scene) => /harbor/i.test(scene)), true);
  clearSceneMemory();
  assert.equal(rememberedScenes("harbor christmas").length, 0);
  const sharp = (await import("sharp")).default;
  const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } } }).jpeg().toBuffer();
  const redder = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 210, g: 40, b: 35 } } }).jpeg().toBuffer();
  const blue = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 40, b: 180 } } }).jpeg().toBuffer();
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
  assert.equal(imageProviders()[0]?.models.length, 11);
  assert.equal(imageProviders()[1]?.id, "midjourney");
  assert.equal(imageProviders()[1]?.secretField, undefined);
  assert.equal(imageProviders()[1]?.models.length, 1);
  assert.equal(generationBlocker(MIDJOURNEY_MODEL_ID), MJ_NOT_CONNECTED);
  await assert.rejects(requestMidjourneyImages({ prompt: "a red cup", mode: "fast" }), {
    name: "MidjourneySessionError",
    message: MJ_NOT_CONNECTED,
  });
  assert.deepEqual(readLocalSettings(), { outputFolder: null, compoundKeywords: false, upscaleEnabled: true, cullingMode: "auto" });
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
  assert.equal(getImageRow("img-parser-miss")?.verdict, "keep");
  assert.equal(getImageRow("img-parser-miss")?.reason, CLEAR_KEEP_REASON);
  assert.equal(getImageRow("img-parser-miss")?.cull_json ?? null, null);
  assert.equal(getImageRow("img-real-reject")?.verdict, "reject");
  assert.equal(getImageRow("img-real-reject")?.reason, "La mano ha sei dita.");
  const storedDefects = JSON.parse(getImageRow("img-real-reject")?.cull_json ?? "[]") as { id: string }[];
  assert.equal(storedDefects[0]?.id, "anatomia");
  assert.equal(
    toJobView(getJobRow(jobId)!).images.find((image) => image.id === "img-real-reject")?.cullDefects[0]?.title,
    "Anatomia umana",
  );
  assert.equal(getJobRow(jobId)?.kept_count, beforeKept + 1);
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
  assert.equal(getImageRow("img-stop-pending")?.verdict, "reject");
  assert.equal(getImageRow("img-stop-pending")?.reason, STOPPED_QA_REASON);
  assert.equal(getJobRow(stopJob)?.kept_count, 1);
  const exported = getImageRow("img-stop-keep")?.export_path ?? "";
  assert.equal(fs.existsSync(exported), true);
  assert.equal(path.dirname(exported), stopFolder);
  const stopCsv = fs.readFileSync(path.join(stopFolder, "genesis-keywords.csv"), "utf8");
  assert.match(stopCsv, /Market stall/);
  assert.match(stopCsv, /001-market-stall\.jpg/);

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
