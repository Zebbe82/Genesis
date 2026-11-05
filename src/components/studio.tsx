"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ZoomIn } from "lucide-react";
import { OutputFolderBar } from "@/components/output-folder-bar";
import { SecretsPanel } from "@/components/secrets-panel";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  COPY_SPACE_CHOICES,
  COPY_SPACE_LABEL,
  FRAMING_CHOICES,
  FRAMING_LABEL,
  LIGHTING_CHOICES,
  LIGHTING_LABEL,
  PEOPLE_CHOICES,
  PEOPLE_LABEL,
  VISUAL_STYLES,
  VISUAL_STYLE_LABEL,
  framePixels,
  type CopySpace,
  type Framing,
  type Lighting,
  type People,
  type VisualStyle,
} from "@/lib/creative";
import { genesisBridge } from "@/lib/desktop";
import { displayedReason, isParserMiss } from "@/lib/cull-reason";
import { keptAreKeyworded, keptAreUpscaled } from "@/lib/delivery";
import {
  DEFAULT_MIDJOURNEY_SETTINGS,
  MJ_DEFAULT_JOBS,
  MJ_DEFAULT_VARIETY,
  MJ_DEFAULT_VERSION,
  MJ_JOB_CHOICES,
  MJ_MAX_KEEP_CHOICES,
  MJ_STYLIZE,
  MJ_VARIETY_MAX,
  MJ_VARIETY_STEP,
  MJ_WEIRD_MAX,
  isMidjourneyModel,
  type MidjourneySpeed,
  type MidjourneyStylize,
} from "@/lib/midjourney";
import { CULL_USD_PER_CHECK, MAX_TARGET, estimateCost, formatUsd, getModel, modelMenuLabel, previewRatio, resolveModelId } from "@/lib/models";
import { imageCatalog } from "@/lib/providers/catalog";
import { batchProgress, imageStep } from "@/lib/pipeline";
import { MAX_LONG_SIDE, MIN_LONG_SIDE, isRatio } from "@/lib/ratios";
import { DESTINATION_REQUIRED } from "@/lib/user-messages";
import { CUSTOM_THEME, stockBrief, themeChoices } from "@/lib/themes";
import { cn } from "@/lib/utils";
import type { CullingMode, JobSummary, JobView } from "@/lib/types";

const catalogModels = imageCatalog.flatMap((provider) => provider.models);
const models = [
  ...catalogModels.filter((item) => isMidjourneyModel(item.id)),
  ...catalogModels.filter((item) => !isMidjourneyModel(item.id)),
];
const themes = themeChoices();
const KEEP_PRESETS = [5, 10, 25, 50, 100, 250, 500] as const;
const SIDEBAR_KEY = "genesis.sidebar";
const LANE_CHOICES = [1, 2, 4, 8, 10] as const;
const LONG_SIDES = [1200, 1250, 1300, 1350, 1400, 1450, 1500] as const;
const FORM_RATIOS = ["3:2", "4:3", "16:9", "1:1", "9:16", "2:3", "21:9"] as const;

const fieldClass =
  "h-9 w-full rounded-lg border border-neutral-700 bg-[#141414] px-2 text-sm text-white outline-none focus-visible:border-neutral-400";

type Status = {
  openrouter: boolean;
  photokeyworder: boolean;
  photokeyworderCredits: number | null;
  photokeyworderNote: string | null;
  midjourney?: boolean;
  midjourneyConnected?: boolean;
  midjourneyReady?: boolean;
};

function styleName(style: string): string {
  if (style === "illustration") return "Illustration";
  if (style === "render3d") return "3D Render";
  return "Photo";
}

function ratioBox(ratio: string): { aspectRatio: string } {
  const [width, height] = ratio.split(":").map(Number);
  return { aspectRatio: width && height ? `${width} / ${height}` : "3 / 2" };
}

type SidebarMemory = {
  themeId?: string;
  customPrompt?: string;
  variety?: number;
  visualStyle?: VisualStyle;
  lighting?: Lighting;
  framing?: Framing;
  people?: People;
  copySpace?: CopySpace;
  modelId?: string;
  concurrency?: number;
  cullingMode?: CullingMode;
  aspectRatio?: string;
  customRatio?: string;
  ratioCustom?: boolean;
  longSide?: number;
  targetKept?: number;
  compoundKeywords?: boolean;
  upscaleEnabled?: boolean;
  outputDir?: string | null;
  mjVersion?: string;
  mjStylize?: MidjourneyStylize;
  mjWeird?: number;
  mjVariety?: number;
  mjRaw?: boolean;
  mjHd?: boolean;
  mjSpeed?: MidjourneySpeed;
  mjMaxKeep?: number;
};

function readSidebar(): SidebarMemory {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SidebarMemory;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const VARIETY_STEPS = [
  { value: 0, label: "Classic" },
  { value: 0.35, label: "Varied" },
  { value: 0.7, label: "Creative" },
  { value: 1, label: "Weird / Paradox" },
] as const;

function snapVariety(value: number): number {
  const span = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  let best: number = VARIETY_STEPS[0].value;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const step of VARIETY_STEPS) {
    const dist = Math.abs(step.value - span);
    if (dist < bestDist) {
      bestDist = dist;
      best = step.value;
    }
  }
  return best;
}

export function Studio({ jobId }: { jobId?: string }) {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [themeIt, setThemeIt] = useState("Christmas");
  const [customPrompt, setCustomPrompt] = useState("");
  const [variety, setVariety] = useState(0);
  const [visualStyle, setVisualStyle] = useState<VisualStyle>("photo");
  const [lighting, setLighting] = useState<Lighting>("auto");
  const [framing, setFraming] = useState<Framing>("auto");
  const [people, setPeople] = useState<People>("auto");
  const [copySpace, setCopySpace] = useState<CopySpace>("auto");
  const [targetCount, setTargetCount] = useState(25);
  const [customKeep, setCustomKeep] = useState(false);
  const [modelId, setModelId] = useState(resolveModelId(null));
  const [lanes, setLanes] = useState<number>(2);
  const [mjVersion, setMjVersion] = useState(MJ_DEFAULT_VERSION);
  const [mjStylize, setMjStylize] = useState<MidjourneyStylize>(DEFAULT_MIDJOURNEY_SETTINGS.stylize);
  const [mjWeird, setMjWeird] = useState(DEFAULT_MIDJOURNEY_SETTINGS.weird);
  const [mjVariety, setMjVariety] = useState(MJ_DEFAULT_VARIETY);
  const [mjRaw, setMjRaw] = useState(true);
  const [mjHd, setMjHd] = useState(false);
  const [mjSpeed, setMjSpeed] = useState<MidjourneySpeed>("fast");
  const [mjMaxKeep, setMjMaxKeep] = useState<number>(DEFAULT_MIDJOURNEY_SETTINGS.maxKeep);
  const [compoundKeywords, setCompoundKeywords] = useState(false);
  const [upscaleEnabled, setUpscaleEnabled] = useState(true);
  const [cullingMode, setCullingMode] = useState<CullingMode>("auto");
  const [ratio, setRatio] = useState<string>("3:2");
  const [customRatio, setCustomRatio] = useState("32:9");
  const [ratioCustom, setRatioCustom] = useState(false);
  const [longSide, setLongSide] = useState(1500);
  const [folder, setFolder] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folderMissing, setFolderMissing] = useState(false);
  const [folderPrompt, setFolderPrompt] = useState(0);
  const [batchStatus, setBatchStatus] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirmLock = useRef(false);

  function loadStatus() {
    void fetch("/api/status", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: Status) => setStatus(payload))
      .catch(() => setStatus(null));
  }

  const loadJobs = useCallback(() => {
    void fetch("/api/jobs", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { jobs: JobSummary[] }) => setJobs(payload.jobs ?? []))
      .catch(() => setJobs([]));
  }, []);

  function restore(memory: SidebarMemory) {
    const legacyModel = window.localStorage.getItem("genesis.modelId");
    if (typeof memory.themeId === "string" && memory.themeId) setThemeIt(memory.themeId);
    if (typeof memory.customPrompt === "string") setCustomPrompt(memory.customPrompt);
    if (typeof memory.variety === "number" && Number.isFinite(memory.variety)) {
      setVariety(snapVariety(memory.variety));
    }
    if (memory.visualStyle) setVisualStyle(memory.visualStyle);
    if (memory.lighting) setLighting(memory.lighting);
    if (memory.framing) setFraming(memory.framing);
    if (memory.people) setPeople(memory.people);
    if (memory.copySpace) setCopySpace(memory.copySpace);
    const rememberedModel = resolveModelId(memory.modelId || legacyModel);
    setModelId(rememberedModel);
    if (typeof memory.concurrency === "number") {
      if (isMidjourneyModel(rememberedModel) && (MJ_JOB_CHOICES as readonly number[]).includes(memory.concurrency)) {
        setLanes(memory.concurrency);
      } else if ((LANE_CHOICES as readonly number[]).includes(memory.concurrency)) {
        setLanes(memory.concurrency);
      }
    }
    if (typeof memory.mjVersion === "string" && memory.mjVersion.trim()) setMjVersion(memory.mjVersion);
    if (memory.mjStylize === "low" || memory.mjStylize === "medium" || memory.mjStylize === "high") {
      setMjStylize(memory.mjStylize);
    }
    if (typeof memory.mjWeird === "number" && Number.isFinite(memory.mjWeird)) setMjWeird(memory.mjWeird);
    if (typeof memory.mjVariety === "number" && Number.isFinite(memory.mjVariety)) setMjVariety(memory.mjVariety);
    if (typeof memory.mjRaw === "boolean") setMjRaw(memory.mjRaw);
    if (typeof memory.mjHd === "boolean") setMjHd(memory.mjHd);
    if (memory.mjSpeed === "fast" || memory.mjSpeed === "relax") setMjSpeed(memory.mjSpeed);
    if (typeof memory.mjMaxKeep === "number" && (MJ_MAX_KEEP_CHOICES as readonly number[]).includes(memory.mjMaxKeep)) {
      setMjMaxKeep(memory.mjMaxKeep);
    }
    if (memory.cullingMode === "manual" || memory.cullingMode === "auto") setCullingMode(memory.cullingMode);
    if (typeof memory.aspectRatio === "string" && memory.aspectRatio) setRatio(memory.aspectRatio);
    if (typeof memory.customRatio === "string" && memory.customRatio) setCustomRatio(memory.customRatio);
    if (typeof memory.ratioCustom === "boolean") setRatioCustom(memory.ratioCustom);
    if (typeof memory.longSide === "number") setLongSide(memory.longSide);
    if (typeof memory.targetKept === "number" && memory.targetKept >= 1 && memory.targetKept <= MAX_TARGET) {
      setTargetCount(Math.floor(memory.targetKept));
      setCustomKeep(!KEEP_PRESETS.includes(memory.targetKept as (typeof KEEP_PRESETS)[number]));
    }
    if (typeof memory.compoundKeywords === "boolean") setCompoundKeywords(memory.compoundKeywords);
    if (typeof memory.upscaleEnabled === "boolean") setUpscaleEnabled(memory.upscaleEnabled);
    void fetch("/api/settings", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { outputFolder?: string | null; compoundKeywords?: boolean; upscaleEnabled?: boolean; cullingMode?: CullingMode }) => {
        const savedFolder = typeof memory.outputDir === "string" ? memory.outputDir : null;
        const serverFolder = payload.outputFolder ?? null;
        setFolder(savedFolder || serverFolder);
        if (typeof memory.compoundKeywords !== "boolean") setCompoundKeywords(payload.compoundKeywords === true);
        if (typeof memory.upscaleEnabled !== "boolean" && typeof payload.upscaleEnabled === "boolean") {
          setUpscaleEnabled(payload.upscaleEnabled);
        }
        if (memory.cullingMode !== "manual" && memory.cullingMode !== "auto" && (payload.cullingMode === "manual" || payload.cullingMode === "auto")) {
          setCullingMode(payload.cullingMode);
        }
        if (
          (memory.cullingMode === "manual" || memory.cullingMode === "auto") &&
          memory.cullingMode !== payload.cullingMode
        ) {
          void fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cullingMode: memory.cullingMode }),
          }).catch(() => undefined);
        }
        if (typeof memory.upscaleEnabled === "boolean" && memory.upscaleEnabled !== payload.upscaleEnabled) {
          void fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ upscaleEnabled: memory.upscaleEnabled }),
          });
        }
        if (savedFolder && savedFolder !== serverFolder) {
          void fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ outputFolder: savedFolder }),
          });
        }
      })
      .catch(() => {
        if (typeof memory.outputDir === "string") setFolder(memory.outputDir);
      })
      .finally(() => setHydrated(true));
  }

  useEffect(() => {
    let cancelled = false;
    loadStatus();
    const statusTimer = window.setInterval(loadStatus, 4000);
    loadJobs();
    void fetch("/api/studio-memory", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { memory?: SidebarMemory | null }) => (payload.memory && typeof payload.memory === "object" ? payload.memory : null))
      .catch(() => null)
      .then((saved) => {
        if (!cancelled) restore(saved ? { ...readSidebar(), ...saved } : readSidebar());
      });
    return () => {
      cancelled = true;
      window.clearInterval(statusTimer);
    };
  }, [loadJobs]);

  useEffect(() => {
    if (!jobId) return;
    loadJobs();
    const timer = window.setInterval(loadJobs, 5000);
    return () => window.clearInterval(timer);
  }, [jobId, loadJobs]);

  useEffect(() => {
    if (!hydrated) return;
    const memory: SidebarMemory = {
      themeId: themeIt,
      customPrompt,
      variety,
      visualStyle,
      lighting,
      framing,
      people,
      copySpace,
      modelId,
      concurrency: lanes,
      aspectRatio: ratio,
      customRatio,
      ratioCustom,
      longSide,
      targetKept: targetCount,
      compoundKeywords,
      upscaleEnabled,
      cullingMode,
      outputDir: folder,
      mjVersion,
      mjStylize,
      mjWeird,
      mjVariety,
      mjRaw,
      mjHd,
      mjSpeed,
      mjMaxKeep,
    };
    window.localStorage.setItem(SIDEBAR_KEY, JSON.stringify(memory));
    window.localStorage.setItem("genesis.modelId", modelId);
    const timer = window.setTimeout(() => {
      void fetch("/api/studio-memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(memory),
      }).catch(() => undefined);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    hydrated,
    themeIt,
    customPrompt,
    variety,
    visualStyle,
    lighting,
    framing,
    people,
    copySpace,
    modelId,
    lanes,
    ratio,
    customRatio,
    ratioCustom,
    longSide,
    targetCount,
    compoundKeywords,
    upscaleEnabled,
    cullingMode,
    folder,
    mjVersion,
    mjStylize,
    mjWeird,
    mjVariety,
    mjRaw,
    mjHd,
    mjSpeed,
    mjMaxKeep,
  ]);

  const chosenRatio = ratioCustom ? customRatio.trim() : ratio;
  const model = getModel(modelId) ?? getModel(resolveModelId(null));
  const midjourneySelected = isMidjourneyModel(model?.id);
  const midjourneyConnected = Boolean(status?.midjourneyConnected);
  const midjourneyReady = Boolean(status?.midjourneyReady);
  const subject = themeIt === CUSTOM_THEME ? customPrompt.trim() : themeIt;
  const ratioOk = isRatio(chosenRatio);
  const ratioPreview = useMemo(() => {
    if (!model || !ratioOk) return null;
    return previewRatio(model.id, chosenRatio);
  }, [model, chosenRatio, ratioOk]);
  const frame = ratioOk ? framePixels(chosenRatio, longSide) : null;
  const cost = model ? estimateCost(model.id, targetCount) : null;

  async function saveKeywordStyle(next: boolean) {
    const previous = compoundKeywords;
    setCompoundKeywords(next);
    setError(null);
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ compoundKeywords: next }),
      });
      const payload = (await response.json()) as { compoundKeywords?: boolean; error?: string };
      if (!response.ok) {
        setCompoundKeywords(previous);
        setError(payload.error ?? "Could not save the keyword style.");
        return;
      }
      setCompoundKeywords(payload.compoundKeywords === true);
    } catch {
      setCompoundKeywords(previous);
      setError("Could not save the keyword style.");
    }
  }

  async function saveUpscale(next: boolean) {
    const previous = upscaleEnabled;
    setUpscaleEnabled(next);
    setError(null);
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upscaleEnabled: next }),
      });
      const payload = (await response.json()) as { upscaleEnabled?: boolean; error?: string };
      if (!response.ok) {
        setUpscaleEnabled(previous);
        setError(payload.error ?? "Could not save the upscale choice.");
        return;
      }
      setUpscaleEnabled(payload.upscaleEnabled !== false);
    } catch {
      setUpscaleEnabled(previous);
      setError("Could not save the upscale choice.");
    }
  }

  async function startJob(): Promise<boolean> {
    if (!folder?.trim()) {
      setFolderMissing(true);
      setError(DESTINATION_REQUIRED);
      setFolderPrompt((value) => value + 1);
      return false;
    }
    if (!model) return false;
    setFolderMissing(false);
    setError(null);
    setStarting(true);
    const brief = stockBrief({
      themeIt,
      customPrompt,
      targetCount,
      ratio: chosenRatio,
      visualStyle,
    });
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderText: subject,
          targetCount,
          brief,
          modelId: model.id,
          longSide,
          variety,
          lanes,
          midjourney: midjourneySelected
            ? {
                version: mjVersion,
                stylize: mjStylize,
                weird: mjWeird,
                variety: mjVariety,
                raw: mjRaw,
                hd: mjHd,
                speed: mjSpeed,
                maxKeep: mjMaxKeep,
              }
            : undefined,
          customTheme: themeIt === CUSTOM_THEME,
          visualStyle,
          lighting,
          framing,
          people,
          copySpace,
          upscaleEnabled,
          cullingMode,
        }),
      });
      const raw = await response.text();
      let payload: { id?: string; error?: string } = {};
      try {
        payload = raw ? (JSON.parse(raw) as { id?: string; error?: string }) : {};
      } catch {
        setError(raw.trim().slice(0, 400) || "Could not start the batch.");
        return false;
      }
      if (!response.ok || !payload.id) {
        setError(payload.error || raw.trim().slice(0, 400) || "Could not start the batch.");
        return false;
      }
      loadJobs();
      router.push(`/jobs/${payload.id}`);
      return true;
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : "";
      setError(message || "Could not start the batch.");
      return false;
    } finally {
      setStarting(false);
    }
  }

  async function confirmAndStart() {
    if (confirmLock.current) return;
    confirmLock.current = true;
    const started = await startJob();
    confirmLock.current = false;
    if (started) setConfirmOpen(false);
  }

  async function changeFolderFromConfirm() {
    setError(null);
    const bridge = genesisBridge();
    if (!bridge) {
      setError("Choose the folder in the Genesis app.");
      return;
    }
    const picked = await bridge.pickFolder();
    if (!picked) return;
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outputFolder: picked }),
      });
      const payload = (await response.json()) as { outputFolder?: string | null; error?: string };
      if (!response.ok || !payload.outputFolder) {
        setError(payload.error ?? "Could not save the folder.");
        return;
      }
      setFolder(payload.outputFolder);
      setFolderMissing(false);
    } catch {
      setError("Could not save the folder.");
    }
  }

  const confirmAction = useRef(confirmAndStart);
  confirmAction.current = confirmAndStart;
  useEffect(() => {
    if (!confirmOpen) return;
    document.getElementById("confirm-start-button")?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setConfirmOpen(false);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        void confirmAction.current();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmOpen]);

  async function stopBatch() {
    if (!jobId) return;
    setStopping(true);
    try {
      await fetch(`/api/jobs/${jobId}/stop`, { method: "POST" });
      setBatchStatus("stopped");
    } finally {
      setStopping(false);
    }
  }

  const keysReady = Boolean(status?.openrouter && status.photokeyworder);
  const creditsShort =
    status?.photokeyworderCredits != null && status.photokeyworderCredits < targetCount;
  const canStart =
    !starting &&
    subject.length >= 3 &&
    ratioOk &&
    keysReady &&
    !creditsShort &&
    !(midjourneySelected && !midjourneyReady);

  async function openMidjourneyLogin() {
    const bridge = genesisBridge();
    if (!bridge?.connectMidjourney) {
      setError("Open the Genesis app on this computer, then use Accedi a Midjourney.");
      return;
    }
    setError(null);
    await bridge.connectMidjourney();
    loadStatus();
  }

  async function showMidjourneyWindow() {
    const bridge = genesisBridge();
    if (!bridge?.showMidjourney) {
      setError("Open the Genesis app on this computer to show the Midjourney window.");
      return;
    }
    setError(null);
    await bridge.showMidjourney();
  }

  function chooseModel(nextId: string) {
    const entering = isMidjourneyModel(nextId);
    const leaving = isMidjourneyModel(modelId);
    setModelId(nextId);
    if (entering && !leaving) setLanes(MJ_DEFAULT_JOBS);
    if (!entering && leaving && !(LANE_CHOICES as readonly number[]).includes(lanes)) setLanes(2);
  }

  async function openFolder(path: string | null) {
    if (!path) return;
    const bridge = genesisBridge();
    if (!bridge) {
      setError("Open the folder from the Genesis app.");
      return;
    }
    const opened = await bridge.openFolder(path);
    if (!opened) setError("Could not open the folder.");
  }

  if (!hydrated) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[#1a1a1a] text-sm text-neutral-400">
        Loading the studio…
      </div>
    );
  }

  const customTheme = themeIt === CUSTOM_THEME;
  const runningBatch = Boolean(jobId) && batchStatus === "running";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#1a1a1a] lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-neutral-800 bg-[#202020] lg:h-[calc(100vh-4.5rem)] lg:w-[400px] lg:border-r">
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        {jobId ? (
          <Link
            href="/"
            className={cn(buttonVariants(), "h-10 justify-center bg-[#d5ead4] text-sm font-semibold text-[#142016] hover:bg-[#e7f6e6]")}
          >
            + New Batch
          </Link>
        ) : null}
        <Section title="1. Theme & Creative Style">
          <Field label="Theme" htmlFor="theme">
            <select id="theme" className={fieldClass} value={themeIt} onChange={(event) => setThemeIt(event.target.value)}>
              {themes.map((theme) => (
                <option key={theme.it} value={theme.it}>
                  {theme.it}
                </option>
              ))}
            </select>
          </Field>
          <Field label={customTheme ? "Describe your custom theme or scene" : "Custom prompt (optional)"} htmlFor="custom-prompt">
            <Textarea
              id="custom-prompt"
              value={customPrompt}
              onChange={(event) => setCustomPrompt(event.target.value)}
              placeholder={customTheme ? "Describe your custom theme or scene" : "Leave blank to let Genesis generate varied prompts automatically"}
              className={cn(
                "min-h-16 border-neutral-700 bg-[#141414] text-sm text-white",
                customTheme && "border-[#d5ead4]",
                customTheme && customPrompt.trim().length < 3 && "border-red-500",
              )}
            />
            <p className="text-xs leading-5 text-neutral-400">
              {customTheme
                ? variety < 0.5
                  ? "Classic writes a different faithful scene for every image."
                  : "Every scene keeps this subject. Higher variety may add playful or paradoxical situations."
                : "A custom prompt locks that subject into every scene. Leave it blank and Genesis writes varied prompts on the theme."}
            </p>
          </Field>
          <div className="flex flex-col gap-1">
            <Label htmlFor="variety">Prompt variety</Label>
            <select
              id="variety"
              className={fieldClass}
              value={String(snapVariety(variety))}
              onChange={(event) => setVariety(Number(event.target.value))}
            >
              {VARIETY_STEPS.map((step) => (
                <option key={step.value} value={step.value}>
                  {step.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-neutral-400">
              {variety < 0.5
                ? "Classic, realistic commercial scenes."
                : "May generate weird, paradoxical, and humorous situations."}
            </p>
          </div>
          <Field label="Visual style" htmlFor="visual-style">
            <select
              id="visual-style"
              className={fieldClass}
              value={visualStyle}
              onChange={(event) => setVisualStyle(event.target.value as VisualStyle)}
            >
              {VISUAL_STYLES.map((item) => (
                <option key={item} value={item}>
                  {VISUAL_STYLE_LABEL[item]}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Choice label="Lighting" value={lighting} options={LIGHTING_CHOICES} labels={LIGHTING_LABEL} onChange={setLighting} />
            <Choice label="Framing" value={framing} options={FRAMING_CHOICES} labels={FRAMING_LABEL} onChange={setFraming} />
          </div>
          <Field label="People" htmlFor="people">
            <select id="people" className={fieldClass} value={people} onChange={(event) => setPeople(event.target.value as People)}>
              {PEOPLE_CHOICES.map((item) => (
                <option key={item} value={item}>
                  {PEOPLE_LABEL[item]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Copy space" htmlFor="copy-space">
            <select
              id="copy-space"
              className={fieldClass}
              value={copySpace}
              onChange={(event) => setCopySpace(event.target.value as CopySpace)}
            >
              {COPY_SPACE_CHOICES.map((item) => (
                <option key={item} value={item}>
                  {COPY_SPACE_LABEL[item]}
                </option>
              ))}
            </select>
          </Field>
        </Section>

        <Section title="2. Engine & Format">
          <div className="flex flex-col gap-1">
            <Label id="model-label">Model</Label>
            <div
              id="model"
              role="listbox"
              aria-labelledby="model-label"
              className="flex max-h-52 flex-col gap-1 overflow-y-auto rounded-lg border border-neutral-700 bg-[#141414] p-1"
            >
              {models.map((item) => {
                const midjourneyRow = isMidjourneyModel(item.id);
                const selected = item.id === modelId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-model-id={item.id}
                    data-mj-state={midjourneyRow ? (midjourneyConnected ? "connected" : "disconnected") : undefined}
                    className={cn(
                      "rounded-md px-2 py-1.5 text-left text-sm",
                      selected ? "bg-[#d5ead4] font-medium text-[#142016]" : "text-neutral-100 hover:bg-[#262626]",
                    )}
                    onClick={() => chooseModel(item.id)}
                  >
                    <span className="block">{midjourneyRow ? "Midjourney" : modelMenuLabel(item)}</span>
                    {midjourneyRow ? (
                      <span className={cn("block text-xs", selected ? "text-[#243026]" : "text-neutral-400")}>
                        4 immagini a job · {midjourneyConnected ? "Collegato" : "Da collegare"}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {midjourneySelected ? (
              <Field label="Concurrent jobs" htmlFor="mj-jobs">
                <select
                  id="mj-jobs"
                  className={fieldClass}
                  value={lanes}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    setLanes((MJ_JOB_CHOICES as readonly number[]).includes(next) ? next : MJ_DEFAULT_JOBS);
                  }}
                >
                  {MJ_JOB_CHOICES.map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
            <Field label="Parallel lanes" htmlFor="lanes">
              <select
                id="lanes"
                className={fieldClass}
                value={lanes}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setLanes((LANE_CHOICES as readonly number[]).includes(next) ? next : 2);
                }}
              >
                {LANE_CHOICES.map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </Field>
            )}
            <Field label="Aspect ratio" htmlFor="ratio">
              <select
                id="ratio"
                className={fieldClass}
                value={ratioCustom ? "custom" : ratio}
                onChange={(event) => {
                  if (event.target.value === "custom") {
                    setRatioCustom(true);
                    return;
                  }
                  setRatioCustom(false);
                  setRatio(event.target.value);
                }}
              >
                {FORM_RATIOS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
                <option value="custom">Custom</option>
              </select>
            </Field>
          </div>
          {ratioCustom ? (
            <input
              id="custom-ratio"
              aria-label="Custom aspect ratio"
              value={customRatio}
              placeholder="32:9"
              onChange={(event) => setCustomRatio(event.target.value)}
              className={fieldClass}
            />
          ) : null}
          {midjourneySelected ? (
            <div className="flex flex-col gap-2">
              <div id="mj-session" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#262626] px-3 py-3">
                <p className="text-sm text-neutral-100">
                  {midjourneyConnected ? "Collegato" : "Da collegare"}
                  {midjourneyReady && !midjourneyConnected ? " · sessione salvata" : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  {midjourneyConnected ? null : (
                    <button
                      id="accedi-midjourney-panel"
                      type="button"
                      className="text-sm font-medium text-[#d5ead4] underline underline-offset-4"
                      onClick={() => void openMidjourneyLogin()}
                    >
                      Accedi a Midjourney
                    </button>
                  )}
                  <button
                    id="mostra-midjourney"
                    type="button"
                    className="text-sm font-medium text-neutral-200 underline underline-offset-4"
                    onClick={() => void showMidjourneyWindow()}
                  >
                    Mostra finestra Midjourney
                  </button>
                </div>
              </div>
              <p className="text-xs text-neutral-400">
                Genesis writes the prompts and sends them to Midjourney. You do not type them in the browser. These settings are appended as Midjourney flags.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Version" htmlFor="mj-version">
                  <input
                    id="mj-version"
                    value={mjVersion}
                    onChange={(event) => setMjVersion(event.target.value)}
                    className={fieldClass}
                  />
                </Field>
                <Field label="Stylization" htmlFor="mj-stylize">
                  <select
                    id="mj-stylize"
                    className={fieldClass}
                    value={mjStylize}
                    onChange={(event) => setMjStylize(event.target.value as MidjourneyStylize)}
                  >
                    <option value="low">Low ({MJ_STYLIZE.low})</option>
                    <option value="medium">Medium ({MJ_STYLIZE.medium})</option>
                    <option value="high">High ({MJ_STYLIZE.high})</option>
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Weirdness" htmlFor="mj-weird">
                  <input
                    id="mj-weird"
                    type="number"
                    min={0}
                    max={MJ_WEIRD_MAX}
                    value={mjWeird}
                    onChange={(event) => setMjWeird(Number(event.target.value))}
                    className={fieldClass}
                  />
                </Field>
                <Field label="Variety" htmlFor="mj-variety">
                  <input
                    id="mj-variety"
                    type="number"
                    min={0}
                    max={MJ_VARIETY_MAX}
                    step={MJ_VARIETY_STEP}
                    value={mjVariety}
                    onChange={(event) => setMjVariety(Number(event.target.value))}
                    className={fieldClass}
                  />
                </Field>
              </div>
              <p className="text-xs text-neutral-400">Variety starts one step above 0 so the four images are not copies.</p>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Speed" htmlFor="mj-speed">
                  <select
                    id="mj-speed"
                    className={fieldClass}
                    value={mjSpeed}
                    onChange={(event) => setMjSpeed(event.target.value === "relax" ? "relax" : "fast")}
                  >
                    <option value="fast">Fast</option>
                    <option value="relax">Relax</option>
                  </select>
                </Field>
                <Field label="Max keep per series" htmlFor="mj-max-keep">
                  <select
                    id="mj-max-keep"
                    className={fieldClass}
                    value={mjMaxKeep}
                    onChange={(event) => setMjMaxKeep(Number(event.target.value))}
                  >
                    {MJ_MAX_KEEP_CHOICES.map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="flex items-start gap-3 rounded-xl bg-[#262626] px-3 py-3">
                <Checkbox id="mj-raw" checked={mjRaw} onCheckedChange={(checked) => setMjRaw(checked === true)} />
                <label htmlFor="mj-raw" className="grid gap-1 text-sm text-neutral-100">
                  <span className="font-medium">Raw</span>
                  <span className="text-xs leading-5 text-neutral-400">On by default. Turn off for Standard styling.</span>
                </label>
              </div>
              <div className="flex items-start gap-3 rounded-xl bg-[#262626] px-3 py-3">
                <Checkbox id="mj-hd" checked={mjHd} onCheckedChange={(checked) => setMjHd(checked === true)} />
                <label htmlFor="mj-hd" className="grid gap-1 text-sm text-neutral-100">
                  <span className="font-medium">HD</span>
                  <span className="text-xs leading-5 text-neutral-400">
                    Off by default (Standard). HD uses Fast hours faster. Agency size still comes from the local 4x upscale.
                  </span>
                </label>
              </div>
            </div>
          ) : null}
          {ratioPreview?.far ? (
            <p className="text-xs text-red-300">
              {ratioPreview.requested} is far from what this model can emit (nearest is {ratioPreview.generated}). We send{" "}
              {ratioPreview.generated}, then crop to {ratioPreview.requested}.
            </p>
          ) : ratioPreview?.crop ? (
            <p className="text-xs text-neutral-400">
              {ratioPreview.requested} is not native (nearest is {ratioPreview.generated}). We send {ratioPreview.generated}, then crop to{" "}
              {ratioPreview.requested}.
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Long side" htmlFor="long-side">
              <select
                id="long-side"
                className={fieldClass}
                value={longSide}
                onChange={(event) => setLongSide(Number(event.target.value))}
              >
                {LONG_SIDES.map((side) => (
                  <option key={side} value={side}>
                    {side} px
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div id="good-count" className="rounded-xl border border-[#d5ead4]/50 bg-[#1c241c] px-3 py-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-base font-semibold text-white">Good images to keep</p>
              <span className="rounded-full bg-[#d5ead4] px-2.5 py-0.5 text-sm font-semibold text-[#142016]">{targetCount}</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {KEEP_PRESETS.map((count) => (
                <button
                  key={count}
                  type="button"
                  className={cn(
                    "h-8 rounded-full px-3 text-sm",
                    !customKeep && targetCount === count ? "bg-[#d5ead4] font-semibold text-[#142016]" : "bg-[#141414] text-neutral-200",
                  )}
                  onClick={() => {
                    setCustomKeep(false);
                    setTargetCount(count);
                  }}
                >
                  {count}
                </button>
              ))}
              <button
                type="button"
                className={cn(
                  "h-8 rounded-full px-3 text-sm",
                  customKeep ? "bg-[#d5ead4] font-semibold text-[#142016]" : "bg-[#141414] text-neutral-200",
                )}
                onClick={() => setCustomKeep(true)}
              >
                Custom
              </button>
            </div>
            {customKeep ? (
              <input
                id="good-count-custom"
                aria-label="Custom number of good images"
                type="number"
                min={1}
                max={MAX_TARGET}
                value={targetCount}
                onChange={(event) => {
                  const next = Math.floor(Number(event.target.value));
                  if (!Number.isFinite(next)) return;
                  setTargetCount(Math.min(MAX_TARGET, Math.max(1, next)));
                }}
                className={cn(fieldClass, "mt-2")}
              />
            ) : null}
            <p className="mt-2 text-xs text-neutral-400">Any number from 1 to {MAX_TARGET}. Extra generations may run so the kept images pass QA.</p>
          </div>
          <p className="text-xs text-neutral-400">
            {MIN_LONG_SIDE}–{MAX_LONG_SIDE} px. Extra generations may run so the kept images pass QA.
          </p>
        </Section>

        <Section title="3. Destination & Cost">
          <OutputFolderBar
            folder={folder}
            invalid={folderMissing}
            promptToken={folderPrompt}
            onFolder={(next) => {
              setFolder(next);
              setFolderMissing(false);
              setError(null);
            }}
          />
          <Field label="Keywords" htmlFor="keywords">
            <select
              id="keywords"
              className={fieldClass}
              value={compoundKeywords ? "1" : "0"}
              onChange={(event) => void saveKeywordStyle(event.target.value === "1")}
            >
              <option value="0">Single words</option>
              <option value="1">Compound phrases</option>
            </select>
            <p className="text-xs text-neutral-400">{compoundKeywords ? "Example: shopping mall." : "Example: shopping, mall."}</p>
          </Field>
          <div className="flex items-start gap-3 rounded-xl bg-[#262626] px-3 py-3">
            <Checkbox
              id="upscale-enabled"
              checked={upscaleEnabled}
              onCheckedChange={(checked) => void saveUpscale(checked === true)}
            />
            <label htmlFor="upscale-enabled" className="grid gap-1 text-sm text-neutral-100">
              <span className="font-medium">4x AI Upscale before export</span>
              <span className="text-xs leading-5 text-neutral-400">
                Uncheck to export native resolution with embedded keywords if you use your own external upscaler.
              </span>
            </label>
          </div>
          <Field label="Culling" htmlFor="culling-mode">
            <select
              id="culling-mode"
              className={fieldClass}
              value={cullingMode}
              onChange={(event) => {
                const next = event.target.value === "manual" ? "manual" : "auto";
                setCullingMode(next);
                void fetch("/api/settings", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ cullingMode: next }),
                }).catch(() => undefined);
              }}
            >
              <option value="auto">Automatic (AI Judge)</option>
              <option value="manual">Manual (Review Yourself)</option>
            </select>
            <p className="text-xs text-neutral-400">
              {cullingMode === "manual"
                ? "Every generation is kept for you to reject. Keywording and export start when you send the kept images."
                : "The AI judge keeps or rejects each wave until the target is filled, then keywords and exports."}
            </p>
          </Field>
          <SecretsPanel onSaved={loadStatus} />
          {cost && model ? (
            <div className="rounded-xl bg-[#262626] px-3 py-3">
              <p className="text-sm font-medium text-white">Estimated Cost Summary</p>
              <p className="mt-1 text-lg text-white">
                about {formatUsd(cost.usd)}
              </p>
              <p className="mt-1 text-xs leading-5 text-neutral-400">
                {targetCount} good images · {model.name} ·{" "}
                {midjourneySelected
                  ? `${lanes} concurrent ${lanes === 1 ? "job" : "jobs"}, ${mjMaxKeep} kept per series. Each job is 4 images and uses your Midjourney plan.`
                  : `${lanes} ${lanes === 1 ? "lane" : "lanes"}.`}{" "}
                Generation uses a safety cap of 3×.
                {cullingMode === "manual"
                  ? "Manual review (no AI QA cost)."
                  : `QA culling uses Gemini 4 Argon, about ${formatUsd(CULL_USD_PER_CHECK)} per check.`}{" "}
                Variety does not change the price.
              </p>
            </div>
          ) : null}
          {status && !status.openrouter ? <p className="text-sm text-red-300">The OpenRouter API key is required.</p> : null}
          {creditsShort ? (
            <p className="text-sm text-red-300">
              PhotoKeyworder credits after the last image: {status?.photokeyworderCredits}. {targetCount} kept images need at least{" "}
              {targetCount}.
            </p>
          ) : null}
          {themeIt === CUSTOM_THEME && customPrompt.trim().length < 3 ? (
            <p className="text-sm text-neutral-400">Write a custom prompt, or pick a theme.</p>
          ) : null}
          {status?.photokeyworderNote ? <p className="text-sm text-neutral-400">{status.photokeyworderNote}</p> : null}
          {error ? <p className="text-sm text-red-300">{error}</p> : null}
        </Section>
        </div>
        <div className="border-t border-neutral-800 bg-[#202020] px-4 py-3">
          {runningBatch ? (
            <Button
              id="stop-button"
              type="button"
              className="h-12 w-full bg-red-700 text-base font-semibold text-white hover:bg-red-600"
              disabled={stopping}
              onClick={() => void stopBatch()}
            >
              {stopping ? "Stopping…" : "Stop Batch"}
            </Button>
          ) : (
            <Button
              id="start-button"
              type="button"
              className="h-12 w-full bg-[#d5ead4] text-base font-semibold text-[#142016] hover:bg-[#e7f6e6]"
              disabled={!canStart}
              onClick={() => {
                if (!folder?.trim()) {
                  setFolderMissing(true);
                  setError(DESTINATION_REQUIRED);
                  setFolderPrompt((value) => value + 1);
                  return;
                }
                setConfirmOpen(true);
              }}
            >
              {starting ? "Starting…" : "Start Batch"}
            </Button>
          )}
        </div>
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {jobId ? (
          <BatchWorkspace id={jobId} jobs={jobs} onStatus={setBatchStatus} onOpenFolder={(path) => void openFolder(path)} />
        ) : (
          <Overview
            theme={themeIt}
            visualStyle={VISUAL_STYLE_LABEL[visualStyle]}
            lighting={LIGHTING_LABEL[lighting]}
            framing={FRAMING_LABEL[framing]}
            people={PEOPLE_LABEL[people]}
            copySpace={COPY_SPACE_LABEL[copySpace]}
            ratio={chosenRatio}
            frame={frame}
            folder={folder}
            modelName={model?.name ?? ""}
            jobs={jobs}
            upscaleEnabled={upscaleEnabled}
            onOpenFolder={(path) => void openFolder(path)}
          />
        )}
      </div>
      {confirmOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="folder-confirm-title"
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-neutral-700 bg-[#202020] p-5 shadow-2xl">
            <h2 id="folder-confirm-title" className="text-lg font-semibold text-white">
              Save this batch to
            </h2>
            <p className="mt-1 text-sm text-neutral-400">
              Confirm the destination folder before the first image is generated.
            </p>
            <p className="mt-4 break-all rounded-lg bg-black px-3 py-3 font-mono text-sm text-[#d5ead4]">
              {folder}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                id="confirm-start-button"
                type="button"
                className="h-10 bg-[#d5ead4] text-sm font-semibold text-[#142016] hover:bg-[#e7f6e6]"
                disabled={starting}
                onClick={() => void confirmAndStart()}
              >
                {starting ? "Starting…" : "Confirm & Start Batch"}
              </Button>
              <Button type="button" variant="outline" className="h-10" onClick={() => void changeFolderFromConfirm()}>
                Change Folder...
              </Button>
              <Button type="button" variant="ghost" className="h-10" onClick={() => setConfirmOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold tracking-wide text-neutral-200 uppercase">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  labels,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  onChange: (value: T) => void;
}) {
  const id = label.toLowerCase().replace(/[^a-z]+/g, "-");
  return (
    <Field label={label} htmlFor={id}>
      <select id={id} className={fieldClass} value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((item) => (
          <option key={item} value={item}>
            {labels[item]}
          </option>
        ))}
      </select>
    </Field>
  );
}

function Overview({
  theme,
  visualStyle,
  lighting,
  framing,
  people,
  copySpace,
  ratio,
  frame,
  folder,
  modelName,
  jobs,
  upscaleEnabled,
  onOpenFolder,
}: {
  theme: string;
  visualStyle: string;
  lighting: string;
  framing: string;
  people: string;
  copySpace: string;
  ratio: string;
  frame: ReturnType<typeof framePixels> | null;
  folder: string | null;
  modelName: string;
  jobs: JobSummary[];
  upscaleEnabled: boolean;
  onOpenFolder: (path: string | null) => void;
}) {
  const badges = [theme, visualStyle, lighting, framing, people, copySpace];
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <section className="rounded-2xl bg-[#262626] p-4 sm:p-5">
        <h1 className="text-lg font-medium text-white">Live batch preview</h1>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row">
          <div className="flex w-full max-w-[280px] items-center justify-center rounded-xl bg-black p-3">
            <div className="w-full rounded-md border border-neutral-600 bg-[#1a1a1a]" style={ratioBox(ratio)} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <p className="text-sm text-neutral-300">{ratio} frame · {modelName}</p>
            {frame ? (
              <p className="text-base leading-6 text-white">
                {upscaleEnabled
                  ? `${frame.width} × ${frame.height} px → ${frame.upWidth} × ${frame.upHeight} px (${frame.megapixels} MP) JPEG ready for agencies`
                  : `${frame.width} × ${frame.height} px JPEG ready for agencies`}
              </p>
            ) : (
              <p className="text-sm text-red-300">Enter a valid aspect ratio.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {badges.map((badge) => (
                <span key={badge} className="rounded-full bg-[#1a1a1a] px-2.5 py-1 text-xs text-neutral-200">
                  {badge}
                </span>
              ))}
            </div>
            <p className="break-all text-sm text-neutral-400">{folder || "No destination folder yet."}</p>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-white">Recent batches</h2>
        {jobs.length === 0 ? <Workflow /> : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {jobs.map((job) => (
              <li key={job.id} className="flex gap-3 rounded-xl bg-[#262626] p-3">
                <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-black">
                  {job.previewImageId ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/images/${job.previewImageId}`} alt="" className="h-full w-full object-contain" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{job.orderText}</p>
                  <p className="text-xs text-neutral-400">
                    {job.keptCount}/{job.targetCount} kept · {job.status}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Link href={`/jobs/${job.id}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-8")}>
                      View
                    </Link>
                    <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => onOpenFolder(job.outputFolder)}>
                      Open folder
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Workflow() {
  const steps = [
    ["1", "Generate & Cull"],
    ["2", "PhotoKeyworder Metadata"],
    ["3", "4x GPU Upscale"],
    ["4", "Save Ready JPEGs"],
  ];
  return (
    <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {steps.map(([number, label]) => (
        <li key={number} className="rounded-xl bg-[#262626] px-4 py-4">
          <span className="mb-3 grid size-7 place-items-center rounded-full bg-[#d5ead4] text-sm font-semibold text-[#142016]">
            {number}
          </span>
          <p className="text-sm text-white">{label}</p>
        </li>
      ))}
    </ol>
  );
}

function BatchWorkspace({
  id,
  jobs,
  onStatus,
  onOpenFolder,
}: {
  id: string;
  jobs: JobSummary[];
  onStatus: (status: string) => void;
  onOpenFolder: (path: string | null) => void;
}) {
  const router = useRouter();
  const [job, setJob] = useState<JobView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keywording, setKeywording] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspectSize, setInspectSize] = useState<{ width: number; height: number } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [upscalingNow, setUpscalingNow] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/jobs/${id}`, { cache: "no-store" });
    if (response.status === 404) {
      setError("This batch is not here.");
      return null;
    }
    if (!response.ok) {
      setError("Could not read the batch.");
      return null;
    }
    const payload = (await response.json()) as JobView;
    setJob(payload);
    onStatus(payload.status);
    setError(null);
    return payload;
  }, [id, onStatus]);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      const payload = await load().catch(() => null);
      if (stop || !payload) return;
      if (
        payload.status === "running" ||
        payload.keywordStatus === "running" ||
        payload.upscale ||
        payload.pipelineStage === "keyword" ||
        payload.pipelineStage === "export"
      ) {
        timer = setTimeout(() => void tick(), 1200);
      }
    }
    void tick();
    void fetch("/api/settings", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { outputFolder?: string | null }) => setFolder(payload.outputFolder ?? null))
      .catch(() => setFolder(null));
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [load, refreshTick]);

  useEffect(() => {
    if (!inspectId) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setInspectId(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspectId]);

  async function override(imageId: string, verdict: "keep" | "reject") {
    const response = await fetch(`/api/jobs/${id}/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageId, verdict }),
    });
    if (!response.ok) return;
    setJob((await response.json()) as JobView);
    setRefreshTick((value) => value + 1);
  }

  async function setBatchUpscale(enabled: boolean, run: boolean) {
    setUpscalingNow(true);
    try {
      const response = await fetch(`/api/jobs/${id}/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, run }),
      });
      if (!response.ok) return;
      setJob((await response.json()) as JobView);
      setRefreshTick((value) => value + 1);
    } finally {
      setUpscalingNow(false);
    }
  }

  async function keyword() {
    setKeywording(true);
    try {
      const response = await fetch(`/api/jobs/${id}/keyword`, { method: "POST" });
      const payload = (await response.json()) as JobView & { error?: string };
      if (!response.ok) {
        setError(payload.error ?? "Keywording did not start.");
        return;
      }
      setJob(payload);
    } catch {
      setError("Keywording did not start.");
    } finally {
      setKeywording(false);
    }
  }

  if (error && !job) return <p className="text-sm text-white">{error}</p>;
  if (!job) return <p className="text-sm text-neutral-300">Loading the batch…</p>;

  const progress = batchProgress(job, folder);
  const kept = job.images.filter((image) => image.verdict === "keep");
  const keywordsReady = keptAreKeyworded(job.images);
  const readyToDownload = keywordsReady && keptAreUpscaled(job.images);

  const switchItems = jobs.map((item) => ({
    id: item.id,
    label: `${item.orderText} · ${item.status} · ${item.keptCount}/${item.targetCount}`,
  }));
  if (!switchItems.some((item) => item.id === id)) {
    switchItems.unshift({
      id,
      label: `${job.brief.themeIt} · ${job.status} · ${job.keptCount}/${job.targetCount}`,
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {job.cullingMode === "manual" && job.status === "stopped" && kept.length > 0 ? (
        <section className="rounded-2xl border border-[#d5ead4] bg-[#1c2a1c] px-4 py-4">
          <p className="text-base font-semibold text-white">
            Batch stopped. {kept.length} kept {kept.length === 1 ? "image is" : "images are"} not in the destination folder yet.
          </p>
          <p className="mt-1 text-sm text-neutral-300">
            One click sends them to PhotoKeyworder and exports the JPEGs to {job.outputFolder || "the destination folder"}.
          </p>
          <Button
            type="button"
            className="mt-3 h-11 bg-[#d5ead4] px-4 text-sm font-semibold text-[#142016] hover:bg-[#e7f6e6]"
            disabled={keywording || job.keywordStatus === "running" || readyToDownload}
            onClick={() => void keyword()}
          >
            Send Kept Images to PhotoKeyworder & Export
          </Button>
        </section>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-medium text-white">{job.brief.themeIt}</h1>
          <p className="text-sm text-neutral-400">
            {job.targetCount} good images · {job.images[0]?.requestedRatio ?? ""} · {job.modelName}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            id="new-batch-button"
            href="/"
            className={cn(buttonVariants(), "h-10 bg-[#d5ead4] px-4 text-sm font-semibold text-[#142016] hover:bg-[#e7f6e6]")}
          >
            + New Batch
          </Link>
          <Link
            id="all-batches-button"
            href="/"
            className={cn(buttonVariants({ variant: "outline" }), "h-10 border-neutral-500 bg-[#141414] text-sm font-semibold text-white hover:bg-[#1a1a1a]")}
          >
            All Batches
          </Link>
          <select
            id="batch-switcher"
            aria-label="Recent batches"
            className="h-10 max-w-[260px] rounded-lg border border-neutral-600 bg-[#141414] px-2 text-sm font-medium text-white"
            value={id}
            onChange={(event) => {
              const next = event.target.value;
              if (next && next !== id) router.push(`/jobs/${next}`);
            }}
          >
            {switchItems.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          {job.cullingMode === "manual" && job.status !== "running" ? (
            <Button
              id="send-kept-button"
              type="button"
              className="h-10 bg-[#d5ead4] px-4 text-sm font-semibold text-[#142016] hover:bg-[#e7f6e6]"
              disabled={keywording || job.keywordStatus === "running" || kept.length === 0 || readyToDownload}
              onClick={() => void keyword()}
            >
              Send Kept Images to PhotoKeyworder & Export
            </Button>
          ) : null}
          {(job.status === "running" && (job.pipelineStage === "generate" || job.pipelineStage === "keyword")) ? (
            <label className="flex h-10 items-center gap-2 rounded-lg border border-neutral-600 px-3 text-sm text-neutral-100">
              <Checkbox
                checked={job.upscaleEnabled}
                onCheckedChange={(checked) => void setBatchUpscale(checked === true, false)}
              />
              4x Upscale
            </label>
          ) : null}
          {(job.status === "done" || job.status === "stopped") && !job.upscaleEnabled && kept.length > 0 ? (
            <Button
              id="upscale-now-button"
              type="button"
              className="h-10"
              disabled={upscalingNow}
              onClick={() => void setBatchUpscale(true, true)}
            >
              Upscale 4x Now
            </Button>
          ) : null}
          {job.status === "running" ? (
            <Button
              id="stop-button-panel"
              type="button"
              className="h-10 bg-red-700 text-white hover:bg-red-600"
              onClick={() => {
                void fetch(`/api/jobs/${id}/stop`, { method: "POST" }).then(() => load());
              }}
            >
              Stop Batch
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="h-10" onClick={() => onOpenFolder(job.outputFolder)}>
            Open Folder
          </Button>
        </div>
      </div>
      <section className="rounded-2xl bg-[#262626] px-4 py-3" aria-live="polite">
        <p className="mb-3 text-sm text-neutral-300">{progress.stepTitle}</p>
        <div className="mb-2 h-2 overflow-hidden rounded-full bg-[#141414]">
          <div className="h-full rounded-full bg-[#d7e0d4]" style={{ width: `${progress.percent}%` }} />
        </div>
        <div className="mb-3 flex justify-between text-xs text-neutral-400">
          <span>Batch progress</span>
          <strong className="text-white">{progress.percent}%</strong>
        </div>
        <ol className="flex flex-col gap-2">
          {progress.stages.map((stage, index) => (
            <li key={stage.title} className="grid grid-cols-[22px_1fr] gap-x-2 text-sm">
              <span
                className={cn(
                  "row-span-2 grid size-[22px] place-items-center self-center rounded-full text-[11px]",
                  stage.state === "done" ? "bg-[#d7e0d4] text-[#1a1a1a]" : "bg-[#1a1a1a] text-neutral-200",
                  stage.state === "run" && "outline outline-[#d7e0d4]",
                )}
              >
                {index + 1}
              </span>
              <span className="text-neutral-100">{stage.title}</span>
              <span className={cn("text-neutral-400", stage.state === "done" && "text-[#d7e0d4]")}>{stage.detail}</span>
            </li>
          ))}
        </ol>
      </section>
      {job.error && job.status !== "stopped" ? <p className="text-sm text-red-300">{job.error}</p> : null}
      {job.keywordError && job.keywordStatus !== "done" ? <p className="text-sm text-red-300">{job.keywordError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          id="keyword-button"
          type="button"
          variant={job.cullingMode === "manual" ? "default" : "outline"}
          className={
            job.cullingMode === "manual"
              ? "h-12 bg-[#d5ead4] px-5 text-base font-semibold text-[#142016] hover:bg-[#e7f6e6]"
              : undefined
          }
          disabled={job.status === "running" || keywording || job.keywordStatus === "running" || kept.length === 0 || readyToDownload}
          onClick={() => void keyword()}
        >
          {job.cullingMode === "manual"
            ? "Send Kept Images to PhotoKeyworder & Export"
            : job.keywordStatus === "partial" || job.keywordStatus === "failed"
              ? "Resume keywording"
              : "Send kept images to PhotoKeyworder"}
        </Button>
        <a
          href={keywordsReady ? `/api/jobs/${id}/csv` : undefined}
          aria-disabled={!keywordsReady}
          className={cn(buttonVariants({ variant: "outline" }), !keywordsReady && "pointer-events-none opacity-50")}
        >
          Download CSV
        </a>
      </div>
      {job.images.length === 0 ? (
        <p className="text-sm text-neutral-400">No images yet. The first one is generating.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {job.images.map((image) => {
            const verdict = image.verdict === "reject" && isParserMiss(image.reason) ? "keep" : image.verdict;
            const step = imageStep(image, job);
            return (
              <li key={image.id} className="overflow-hidden rounded-xl bg-[#262626]">
                {verdict === "error" ? (
                  <div className="flex items-center justify-center bg-black px-3 text-center text-sm text-neutral-400" style={ratioBox(image.requestedRatio)}>
                    Generation failed
                  </div>
                ) : (
                  <button
                    type="button"
                    className="group relative block w-full overflow-hidden bg-black"
                    style={ratioBox(image.requestedRatio)}
                    aria-label="Open at the engine's real size"
                    onClick={() => {
                      setInspectSize(null);
                      setInspectId(image.id);
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/images/${image.id}`}
                      alt={image.title || displayedReason({ ...image, verdict })}
                      className={cn("absolute inset-0 h-full w-full object-contain", verdict === "reject" && "opacity-80")}
                    />
                    <span className="pointer-events-none absolute top-2 right-2 grid size-8 place-items-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100">
                      <ZoomIn className="size-4" aria-hidden />
                    </span>
                  </button>
                )}
                <div className="flex flex-col gap-2 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      className={
                        verdict === "keep"
                          ? "border-transparent bg-emerald-800 text-emerald-50"
                          : verdict === "pending"
                            ? "border-transparent bg-amber-700 text-amber-50"
                            : undefined
                      }
                      variant={verdict === "reject" ? "destructive" : "secondary"}
                    >
                      {verdict === "keep" ? "Kept" : verdict === "reject" ? "Rejected" : verdict === "pending" ? "Judging QA..." : "Error"}
                    </Badge>
                    <span className="text-xs text-neutral-400">
                      {styleName(image.style)} · {image.requestedRatio}
                      {image.cropped ? ` · cropped from ${image.generateRatio}` : ""}
                    </span>
                  </div>
                  {step ? <p className="text-xs text-[#d7e0d4]">{step}</p> : null}
                  <p className="text-sm text-neutral-200">{displayedReason({ ...image, verdict })}</p>
                  {verdict === "keep" && image.title ? (
                    <div className="flex flex-col gap-1">
                      <p className="text-sm font-semibold text-white">{image.title}</p>
                      {image.description ? <p className="text-sm text-neutral-300">{image.description}</p> : null}
                      {image.keywords && image.keywords.length > 0 ? (
                        <p className="text-xs leading-5 text-neutral-400">
                          <span className="mr-2 inline-flex rounded-full bg-[#1a1a1a] px-2 py-0.5 text-[11px] text-neutral-200">
                            {image.keywords.length}
                          </span>
                          {image.keywords.join(", ")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <details className="text-xs text-neutral-400">
                    <summary className="cursor-pointer text-neutral-300">Show prompt</summary>
                    <p className="mt-1 whitespace-pre-wrap text-neutral-300">{image.prompt}</p>
                  </details>
                  {verdict === "reject" ? (
                    <Button type="button" variant="outline" onClick={() => void override(image.id, "keep")}>
                      Keep anyway
                    </Button>
                  ) : null}
                  {verdict === "keep" ? (
                    <Button type="button" variant="ghost" onClick={() => void override(image.id, "reject")}>
                      Reject anyway
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {inspectId ? (
        <div role="dialog" aria-modal="true" aria-label="Image at real size" className="fixed inset-0 z-50 overflow-auto bg-black">
          <div className="sticky top-0 z-10 flex justify-end p-3">
            <button type="button" className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-black" onClick={() => setInspectId(null)}>
              Close
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/images/${inspectId}?source=engine`}
            alt="Generated file at real size"
            className="mx-auto block max-w-none"
            style={inspectSize ? { width: inspectSize.width, height: inspectSize.height } : undefined}
            onLoad={(event) => {
              const img = event.currentTarget;
              setInspectSize({ width: img.naturalWidth, height: img.naturalHeight });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
