export type Style = "photo" | "illustration" | "render3d";

export type RatioQuota = {
  ratio: string;
  count: number;
};

export type CullingMode = "auto" | "manual";

export type Brief = {
  themeIt: string;
  themeEn: string;
  photoCount: number;
  illustrationCount: number;
  ratios: RatioQuota[];
  frames: boolean;
  centralCopyspace: boolean;
  noText: boolean;
  notes: string[];
  /** Short catalog subject, such as "a cat". Empty for a custom theme. */
  baseSubject?: string;
};

export type PlannedPrompt = {
  background?: "scene" | "white" | "black";
  index: number;
  style: Style;
  requestedRatio: string;
  generateRatio: string;
  crop: boolean;
  far: boolean;
  prompt: string;
  /** Stable concept identity. Absent on plans made before 0.1.11. */
  conceptKey?: string;
  /** Slider value used to build this plan. Absent means do not skip near-duplicates. */
  variety?: number;
  /** Composition label, separate from the concept. */
  framing?: string;
  /** Scene sentence alone, without style, light, or constraints. Absent on older plans. */
  scene?: string;
};

export type JobStatus = "running" | "paused" | "done" | "failed" | "stopped";

export type PipelineStage = "generate" | "keyword" | "export" | "done";
export type GenerationActivity = "waiting" | "downloading" | "saving" | "unavailable";

export type KeywordStatus =
  | "off"
  | "missing_token"
  | "awaiting_connection"
  | "running"
  | "done"
  | "partial"
  | "failed";

export type Verdict = "keep" | "reject" | "error" | "pending";

/** One visible defect from the checklist. Absent when the image is kept. */
export type CullDefect = {
  id: string;
  title: string;
  reason: string;
};

export type JobImage = {
  id: string;
  slotIndex: number;
  prompt: string;
  style: Style;
  requestedRatio: string;
  generateRatio: string;
  cropped: boolean;
  verdict: Verdict;
  verdictSource: "qa" | "override" | "generation" | "pending";
  reason: string;
  /** Absolute path of the JPEG copied into the destination folder. */
  exportPath?: string | null;
  /** Native preview in the export folder; never counts as a finished export. */
  previewPath?: string | null;
  cullDefects: CullDefect[];
  title: string | null;
  description: string | null;
  keywords: string[] | null;
  metadataWritePending?: boolean;
  agencyReady: boolean;
  /** "skipped" when the user exported native resolution. "done" after AI upscale. */
  upscaleStatus?: "done" | "skipped" | "failed" | null;
};

export type JobView = {
  background?: string;
  id: string;
  orderText: string;
  targetCount: number;
  brief: Brief;
  modelId: string;
  modelName: string;
  midjourney?: { version: string; hd: boolean };
  autoKeyword: boolean;
  safetyCap: number;
  status: JobStatus;
  keptCount: number;
  attemptCount: number;
  error: string | null;
  keywordStatus: KeywordStatus;
  keywordError: string | null;
  keywordCredits: number | null;
  simulation: boolean;
  longSide: number;
  visualStyle: string;
  lighting: string;
  framing: string;
  people: string;
  copySpace: string;
  outputFolder: string | null;
  /** Snapshotted when the batch starts. Default is on. */
  upscaleEnabled: boolean;
  /** Automatic AI judge, or keep every generation for a person to review. */
  cullingMode: CullingMode;
  cullSavedOnly?: boolean;
  canResume?: boolean;
  canJudgeSaved?: boolean;
  finishingStop?: boolean;
  labSample?: boolean;
  qualityCosts?: import("./qa-costs").QaCostSummary;
  pipelineStage: PipelineStage;
  generationActivity?: GenerationActivity | null;
  createdAt: string;
  updatedAt: string;
  images: JobImage[];
  /** Set only while a local upscale is running. Absent during generation. */
  upscale: { done: number; total: number } | null;
};

export type JobSummary = {
  id: string;
  orderText: string;
  targetCount: number;
  modelName: string;
  status: JobStatus;
  keptCount: number;
  attemptCount: number;
  safetyCap: number;
  simulation: boolean;
  keywordStatus: KeywordStatus;
  createdAt: string;
  previewImageId: string | null;
  outputFolder: string | null;
};
