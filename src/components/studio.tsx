"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ZoomIn } from "lucide-react";
import { ConnectionCard } from "@/components/connection-card";
import { CullingLabPanel } from "@/components/culling-lab-panel";
import { ExplainedAction, MenuHelp, type HelpTopic } from "@/components/menu-help";
import { WorkflowNavigation } from "@/components/workflow-navigation";
import { KeepTarget } from "@/components/keep-target";
import { KeywordingPreferences } from "@/components/keywording-preferences";
import { useOpenPhotoKeyworderAccount } from "@/components/app-frame";
import { PriceStatus, useOpenRouterPrices } from "@/components/openrouter-prices";
import { compareImagePrices, imagePriceGroup, imagePriceText } from "@/lib/pricing";
import { OutputFolderBar, type OutputFolderHandle } from "@/components/output-folder-bar";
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
  type CopySpace,
  type Framing,
  type Lighting,
  type People,
  type VisualStyle,
} from "@/lib/creative";
import { genesisBridge } from "@/lib/desktop";
import { BACKGROUND_CHOICES, BACKGROUND_LABEL, parseBackground, type Background } from "@/lib/background";
import { displayedReason, imageJudgeLabel, isParserMiss } from "@/lib/cull-reason";
import { keptAreKeyworded, keptAreUpscaled } from "@/lib/delivery";
import {
  DEFAULT_MIDJOURNEY_SETTINGS,
  MJ_DEFAULT_JOBS,
  MJ_DEFAULT_VARIETY,
  MJ_DEFAULT_VERSION,
  MJ_JOB_CHOICES,
  MJ_MAX_KEEP_CHOICES,
  MJ_IMAGES_PER_JOB,
  MJ_STYLIZE,
  MJ_VARIETY_MAX,
  MJ_VARIETY_STEP,
  MJ_WEIRD_MAX,
  isMidjourneyModel,
  midjourneySignInRequired,
  MJ_VERIFICATION_PENDING,
  MJ_VERIFICATION_REQUIRED,
  midjourneyAttemptBudget,
  type MidjourneySpeed,
  type MidjourneyStylize,
} from "@/lib/midjourney";
import { MAX_TARGET, MIDJOURNEY_MODEL_ID, attemptBudget, getModel, modelMenuLabel, previewRatio, resolveModelId } from "@/lib/models";
import { imageCatalog } from "@/lib/providers/catalog";
import { batchProgress, emptyBatchMessage, imageStep } from "@/lib/pipeline";
import { isRatio } from "@/lib/ratios";
import { exportSizeHint } from "@/lib/export-resolution";
import { DESTINATION_REQUIRED, USER_STOP_MESSAGE } from "@/lib/user-messages";
import { CUSTOM_THEME, stockBrief, themeChoices } from "@/lib/themes";
import { cn } from "@/lib/utils";
import type { CullingMode, JobSummary, JobView } from "@/lib/types";

const openRouterModels = imageCatalog.find((provider) => provider.id === "openrouter")!.models;
const themes = themeChoices();
const SIDEBAR_KEY = "genesis.sidebar";
const LANE_CHOICES = [1, 2, 4, 8, 10] as const;
const FORM_RATIOS = ["3:2", "4:3", "16:9", "1:1", "9:16", "2:3", "21:9"] as const;
const cullingCurrency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const fieldClass =
  "h-9 w-full rounded-lg border border-border bg-[var(--field)] px-2 text-sm text-white outline-none focus-visible:border-neutral-400";

type Status = {
  developerLab?: boolean;
  openrouter: boolean;
  photokeyworder: boolean;
  photokeyworderCredits: number | null;
  midjourney?: boolean;
  midjourneyConnected?: boolean;
  midjourneyReady?: boolean;
  midjourneyInUse?: boolean;
  midjourneyVerification?: boolean;
  midjourneyVerificationPending?: boolean;
  midjourneySigningIn?: boolean;
  midjourneyNeedsSignIn?: boolean;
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
  layoutVersion?: number;
  background?: Background;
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
  targetKept?: number;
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
  const prices = useOpenRouterPrices();
  const pricedModels = [...openRouterModels].sort((a, b) => compareImagePrices(a, b, prices.catalog));
  const [hydrated, setHydrated] = useState(false);
  const [themeIt, setThemeIt] = useState("Christmas");
  const [customPrompt, setCustomPrompt] = useState("");
  const [variety, setVariety] = useState(0);
  const [visualStyle, setVisualStyle] = useState<VisualStyle>("photo");
  const [lighting, setLighting] = useState<Lighting>("auto");
  const [framing, setFraming] = useState<Framing>("auto");
  const [people, setPeople] = useState<People>("auto");
  const [copySpace, setCopySpace] = useState<CopySpace>("auto");
  const [background, setBackground] = useState<Background>("auto");
  const [targetCount, setTargetCount] = useState(25);
  const [modelId, setModelId] = useState(resolveModelId(null));
  const lastOpenRouterModel = useRef(resolveModelId(null));
  const [lanes, setLanes] = useState<number>(2);
  const [mjVersion, setMjVersion] = useState(MJ_DEFAULT_VERSION);
  const [mjStylize, setMjStylize] = useState<MidjourneyStylize>(DEFAULT_MIDJOURNEY_SETTINGS.stylize);
  const [mjWeird, setMjWeird] = useState(DEFAULT_MIDJOURNEY_SETTINGS.weird);
  const [mjVariety, setMjVariety] = useState(MJ_DEFAULT_VARIETY);
  const [mjRaw, setMjRaw] = useState(true);
  const [mjHd, setMjHd] = useState(false);
  const [mjSpeed, setMjSpeed] = useState<MidjourneySpeed>("fast");
  const [mjMaxKeep, setMjMaxKeep] = useState<number>(DEFAULT_MIDJOURNEY_SETTINGS.maxKeep);
  const [upscaleEnabled, setUpscaleEnabled] = useState(true);
  const [cullingMode, setCullingMode] = useState<CullingMode>("auto");
  const [ratio, setRatio] = useState<string>("3:2");
  const [customRatio, setCustomRatio] = useState("32:9");
  const [ratioCustom, setRatioCustom] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const lab = status?.developerLab === true;
  const statusRevision = useRef(0);
  const [mjLoggingOut, setMjLoggingOut] = useState(false);
  const [mjReconnect, setMjReconnect] = useState<"required" | "checking" | "requested" | null>(null);
  const [mjLogoutError, setMjLogoutError] = useState("");
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folderMissing, setFolderMissing] = useState(false);
  const folderPicker = useRef<OutputFolderHandle>(null);
  const [batchControl, setBatchControl] = useState<BatchControl | null>(null);
  const [batchAction, setBatchAction] = useState<BatchAction | null>(null);
  const [batchActionError, setBatchActionError] = useState<string | null>(null);
  const [batchRevision, setBatchRevision] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const confirmLock = useRef(false);

  function loadStatus(fresh = false) {
    const revision = ++statusRevision.current;
    return fetch(fresh ? "/api/status?fresh=1" : "/api/status", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: Status) => { if (revision === statusRevision.current) setStatus(payload); })
      .catch(() => { if (revision === statusRevision.current) setStatus(null); });
  }

  const loadJobs = useCallback(() => {
    void fetch("/api/jobs", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { jobs: JobSummary[] }) => setJobs(payload.jobs ?? []))
      .catch(() => setJobs([]));
  }, []);

  const restore = useEffectEvent((memory: SidebarMemory) => {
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
    if (memory.background) setBackground(parseBackground(memory.background));
    const rememberedModel = resolveModelId(memory.modelId || legacyModel);
    setModelId(rememberedModel);
    if (!isMidjourneyModel(rememberedModel)) lastOpenRouterModel.current = rememberedModel;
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
    if (typeof memory.targetKept === "number" && memory.targetKept >= 1 && memory.targetKept <= MAX_TARGET) {
      setTargetCount(Math.floor(memory.targetKept));
    }
    if (typeof memory.upscaleEnabled === "boolean") setUpscaleEnabled(memory.upscaleEnabled);
    void fetch("/api/settings", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { outputFolder?: string | null; upscaleEnabled?: boolean; cullingMode?: CullingMode }) => {
        const savedFolder = typeof memory.outputDir === "string" ? memory.outputDir : null;
        const serverFolder = payload.outputFolder ?? null;
        setFolder(savedFolder || serverFolder);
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
  });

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
      layoutVersion: 2,
      themeId: themeIt,
      customPrompt,
      variety,
      visualStyle,
      lighting,
      framing,
      people,
      copySpace,
      background,
      modelId,
      concurrency: lanes,
      aspectRatio: ratio,
      customRatio,
      ratioCustom,
      targetKept: targetCount,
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
    background,
    modelId,
    lanes,
    ratio,
    customRatio,
    ratioCustom,
    targetCount,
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
  const effectiveMjMaxKeep = cullingMode === "manual" ? MJ_IMAGES_PER_JOB : mjMaxKeep;
  const generationSafetyCap = midjourneySelected ? midjourneyAttemptBudget(targetCount, effectiveMjMaxKeep) : attemptBudget(targetCount);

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

  function showConnectionIssue(message: string) {
    const reconnect = midjourneySignInRequired(message);
    if (!reconnect && message !== MJ_VERIFICATION_REQUIRED && message !== MJ_VERIFICATION_PENDING) return false;
    if (reconnect) setMjReconnect("required");
    void loadStatus(true);
    return true;
  }

  async function startJob(): Promise<boolean> {
    if (!lab && !folder?.trim()) {
      setFolderMissing(true);
      setError(DESTINATION_REQUIRED);
      void folderPicker.current?.choose();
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
          labSample: lab,
          targetCount,
          brief,
          modelId: model.id,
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
          background,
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
        const message = payload.error || raw.trim().slice(0, 400) || "Could not start the batch.";
        if (midjourneySelected && showConnectionIssue(message)) setConfirmOpen(false);
        else setError(message);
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

  const confirmAction = useEffectEvent(confirmAndStart);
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
        void confirmAction();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmOpen]);

  async function controlBatch(action: BatchAction) {
    if (!jobId || batchAction) return;
    setBatchAction(action);
    setBatchActionError(null);
    try {
      const response = await fetch(`/api/jobs/${jobId}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const payload = await response.json() as Partial<BatchControl> & { error?: string };
      if (!response.ok || !payload.status) {
        const message = payload.error ?? "Could not update the batch. Try again.";
        if (!showConnectionIssue(message)) setBatchActionError(message);
        return;
      }
      setBatchControl({ id: jobId, status: payload.status, canResume: payload.canResume, finishingStop: payload.finishingStop, cullSavedOnly: payload.cullSavedOnly, error: null });
      setBatchRevision((value) => value + 1);
    } catch {
      setBatchActionError("Could not update the batch. Try again.");
    } finally {
      setBatchAction(null);
    }
  }

  const keysReady = Boolean(status?.openrouter && (lab || status.photokeyworder));
  const creditsShort =
    !lab && status?.photokeyworderCredits != null && status.photokeyworderCredits < targetCount;
  const canStart =
    !starting &&
    subject.length >= 3 &&
    Number.isInteger(targetCount) && targetCount >= 1 && targetCount <= MAX_TARGET &&
    ratioOk &&
    keysReady &&
    !(midjourneySelected && (mjLoggingOut || mjReconnect === "required" || mjReconnect === "checking" ||
      !midjourneyReady || status?.midjourneyVerification || status?.midjourneyVerificationPending));

  async function openMidjourneyLogin() {
    const bridge = genesisBridge();
    if (!bridge?.connectMidjourney || mjReconnect === "checking") {
      if (bridge?.connectMidjourney) return;
      setError("Open Genesis on this computer and choose Connect Midjourney.");
      return;
    }
    setError(null);
    setMjLogoutError("");
    setMjReconnect("checking");
    try {
      if (await bridge.connectMidjourney() === "busy") throw new Error("Midjourney is signing out.");
      await loadStatus(true);
      setMjReconnect("requested");
    } catch {
      setMjReconnect("required");
      setError("Could not open Midjourney sign-in. Please try again.");
    }
  }

  async function logoutMidjourney() {
    const bridge = genesisBridge();
    if (!bridge?.logoutMidjourney || mjLoggingOut) return;
    setMjLogoutError("");
    setMjLoggingOut(true);
    try {
      const result = await bridge.logoutMidjourney();
      if (result === "busy") setMjLogoutError("Midjourney is working. Stop the batch or wait for it to finish, then try again.");
      else setMjReconnect(null);
      await loadStatus(true);
    } catch {
      setMjLogoutError("Could not log out of Midjourney. Please try again.");
    } finally {
      setMjLoggingOut(false);
    }
  }

  async function showMidjourneyWindow() {
    const bridge = genesisBridge();
    if (!bridge?.showMidjourney) {
      setError("Open the Genesis app on this computer to show the Midjourney window.");
      return;
    }
    setError(null);
    await bridge.showMidjourney();
    void loadStatus(true);
  }

  function chooseModel(nextId: string) {
    const entering = isMidjourneyModel(nextId);
    const leaving = isMidjourneyModel(modelId);
    if (!entering) lastOpenRouterModel.current = nextId;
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
      <div className="flex flex-1 items-center justify-center bg-background text-sm text-muted-foreground">
        Loading the studio…
      </div>
    );
  }

  const customTheme = themeIt === CUSTOM_THEME;
  const currentBatch = batchControl?.id === jobId ? batchControl : null;
  const batchSignIn = midjourneySignInRequired(currentBatch?.error);
  const showMidjourneyStatus = midjourneySelected || status?.midjourneyInUse || batchSignIn ||
    currentBatch?.error === MJ_VERIFICATION_REQUIRED || mjReconnect !== null;
  const verification = showMidjourneyStatus && status?.midjourneyVerification;
  const checkingVerification = showMidjourneyStatus && status?.midjourneyVerificationPending;
  const signingIn = showMidjourneyStatus && (status?.midjourneySigningIn || mjReconnect === "checking");
  const needsMidjourneySignIn = showMidjourneyStatus && (status?.midjourneyNeedsSignIn || mjReconnect === "required" ||
    ((midjourneySelected || batchSignIn || mjReconnect === "requested") && status && !midjourneyReady));
  const connectionRestored = showMidjourneyStatus && midjourneyConnected && (mjReconnect === "requested" || batchSignIn);

  return (
    <div className="studio-shell" data-has-batch={Boolean(jobId)}>
      <section id="studio-controls" className="studio-config" aria-label="Batch settings">
        <header className="studio-config-header">
          <div className="min-w-0">
            <h1 className="text-xl font-medium text-white">{lab ? "Generate a sample" : jobId ? "Next batch settings" : "New batch"}</h1>
            <p className="text-xs text-muted-foreground">{lab ? "Generate once, then compare judges on the same images." : jobId ? "Settings apply to your next batch." : "Choose the content. Genesis handles generation, culling and delivery."}</p>
          </div>
          <button type="button" className="shrink-0 text-sm text-primary underline underline-offset-4" aria-expanded={connectionsOpen} aria-controls="studio-connections" onClick={() => setConnectionsOpen(!connectionsOpen)}>Connections</button>
        </header>
        {verification ? (
          <div className="mx-[18px] mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/60 bg-amber-950/40 p-3" role="alert">
            <div><p className="font-semibold text-amber-100">Midjourney needs verification</p><p className="text-sm text-amber-100/85">Complete the Cloudflare check in the Midjourney window to continue.</p></div>
            <Button type="button" variant="outline" onClick={() => void showMidjourneyWindow()}>Open verification window</Button>
          </div>
        ) : checkingVerification ? (
          <p className="mx-[18px] mb-3 text-sm text-muted-foreground" role="status">Checking the Midjourney connection…</p>
        ) : signingIn || needsMidjourneySignIn ? (
          <div className="mx-[18px] mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/60 bg-accent p-3" role={signingIn ? "status" : "alert"}>
            <div><p className="font-semibold text-foreground">{signingIn ? "Connecting to Midjourney…" : "Sign in to Midjourney"}</p><p className="text-sm text-muted-foreground">{signingIn ? "Genesis is waiting for Midjourney to confirm the account." : "Connect your Midjourney account to generate or resume this batch."}</p></div>
            <Button type="button" disabled={mjLoggingOut || mjReconnect === "checking"} onClick={() => void openMidjourneyLogin()}>{status?.midjourneySigningIn ? "Show sign-in window" : "Connect Midjourney"}</Button>
          </div>
        ) : connectionRestored ? (
          <div className="mx-[18px] mb-3 rounded-lg border border-primary/60 bg-accent p-3" role="status">
            <p className="font-semibold text-foreground">Midjourney connected</p><p className="text-sm text-muted-foreground">{batchSignIn ? "Select Resume Batch to continue." : "You can start your batch."}</p>
          </div>
        ) : null}
        {lab ? null : <div className="px-[18px] pb-3"><WorkflowNavigation /></div>}
        <div id="studio-connections" hidden={!connectionsOpen} className="border-b border-border p-4">
          <div className="grid gap-3">
            <SecretsPanel onSaved={loadStatus} />
            <ConnectionCard
              name="Midjourney"
              status={verification ? "Verification required" : checkingVerification ? "Checking connection" : signingIn ? "Signing in" : midjourneyConnected ? "Connected" : midjourneyReady ? "Saved session" : "Not connected"}
              actions={(
                <>
                  {!midjourneyConnected ? (
                    <Button id="accedi-midjourney-panel" type="button" variant="outline" disabled={mjLoggingOut || mjReconnect === "checking"} onClick={() => void openMidjourneyLogin()}>
                      Connect Midjourney
                    </Button>
                  ) : null}
                  <Button id="mostra-midjourney" type="button" variant="outline" disabled={mjLoggingOut} onClick={() => void showMidjourneyWindow()}>
                    Show Midjourney
                  </Button>
                  {(midjourneyReady || status?.midjourneyVerification || mjLoggingOut) && genesisBridge()?.logoutMidjourney ? (
                    <Button type="button" variant="outline" disabled={mjLoggingOut || status?.midjourneyInUse} onClick={() => void logoutMidjourney()}>
                      {mjLoggingOut ? "Logging out…" : "Log out"}
                    </Button>
                  ) : null}
                </>
              )}
            >
              {status?.midjourneyInUse || mjLogoutError ? (
                <p role="status" className="px-4 pb-3 text-xs text-muted-foreground">
                  {status?.midjourneyInUse ? "Stop the Midjourney batch or wait for it to finish before logging out." : mjLogoutError}
                </p>
              ) : null}
            </ConnectionCard>
          </div>
        </div>
        <div className="studio-form">
          <section className="studio-panel studio-theme">
            <h2 className="studio-theme-heading"><label htmlFor="theme">Choose a theme</label></h2>
            <select id="theme" className={fieldClass} value={themeIt} onChange={(event) => setThemeIt(event.target.value)}>{themes.map((theme) => <option key={theme.it} value={theme.it}>{theme.it}</option>)}</select>
            <Field label={customTheme ? "Describe your subject or scene" : "Additional instructions (optional)"} htmlFor="custom-prompt">
              <Textarea
                id="custom-prompt"
                value={customPrompt}
                onChange={(event) => setCustomPrompt(event.target.value)}
                placeholder={customTheme ? "Describe the subject or scene you want to generate" : "Add details to include in every image"}
                className="studio-prompt text-sm"
              />
            </Field>
            <KeepTarget value={targetCount} onChange={setTargetCount} label={lab ? "Images in sample" : undefined} />
            <p className="text-xs text-muted-foreground">
              {VISUAL_STYLE_LABEL[visualStyle]} · {chosenRatio} · {BACKGROUND_LABEL[background]}
              {people === "auto" ? "" : ` · ${PEOPLE_LABEL[people]}`}
              {variety > 0 ? ` · ${VARIETY_STEPS.find((step) => step.value === snapVariety(variety))?.label}` : ""}
            </p>
            <Advanced title="Style, background & composition">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Image type" htmlFor="visual-style"><select id="visual-style" className={fieldClass} value={visualStyle} onChange={(event) => setVisualStyle(event.target.value as VisualStyle)}>{VISUAL_STYLES.map((item) => <option key={item} value={item}>{VISUAL_STYLE_LABEL[item]}</option>)}</select></Field>
                <Field label="People" htmlFor="people"><select id="people" className={fieldClass} value={people} onChange={(event) => setPeople(event.target.value as People)}>{PEOPLE_CHOICES.map((item) => <option key={item} value={item}>{PEOPLE_LABEL[item]}</option>)}</select></Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Background" htmlFor="background"><select id="background" className={fieldClass} value={background} onChange={(event) => setBackground(parseBackground(event.target.value))}>{BACKGROUND_CHOICES.map((item) => <option key={item} value={item}>{BACKGROUND_LABEL[item]}</option>)}</select></Field>
                <Field label="Aspect ratio" htmlFor="ratio"><select id="ratio" className={fieldClass} value={ratioCustom ? "custom" : ratio} onChange={(event) => { setRatioCustom(event.target.value === "custom"); if (event.target.value !== "custom") setRatio(event.target.value); }}>{FORM_RATIOS.map((item) => <option key={item} value={item}>{item}</option>)}<option value="custom">Custom</option></select></Field>
              </div>
              {ratioCustom ? <Field label="Custom aspect ratio" htmlFor="custom-ratio"><input id="custom-ratio" value={customRatio} placeholder="32:9" onChange={(event) => setCustomRatio(event.target.value)} className={fieldClass} /></Field> : null}
              <Field label="Prompt creativity" help="Prompt creativity" htmlFor="variety"><select id="variety" className={fieldClass} value={String(snapVariety(variety))} onChange={(event) => setVariety(Number(event.target.value))}>{VARIETY_STEPS.map((step) => <option key={step.value} value={step.value}>{step.label}</option>)}</select></Field>
              {variety >= 0.7 ? <p className="text-xs text-muted-foreground">Unusual, humorous or paradoxical situations, while keeping the requested subject.</p> : null}
              <div className="grid grid-cols-2 gap-2"><Choice label="Lighting" value={lighting} options={LIGHTING_CHOICES} labels={LIGHTING_LABEL} onChange={setLighting} /><Choice label="Framing" value={framing} options={FRAMING_CHOICES} labels={FRAMING_LABEL} onChange={setFraming} /></div>
              <Choice label="Copy space" value={copySpace} options={COPY_SPACE_CHOICES} labels={COPY_SPACE_LABEL} onChange={setCopySpace} />
            </Advanced>
          </section>
          <fieldset className="studio-engine-picker">
            <legend className="mb-2 text-sm font-semibold">Image generator</legend>
            <div id="studio-columns" className="studio-columns">
              <div className="studio-panel studio-engine" data-selected={midjourneySelected}>
                <label className="studio-engine-choice" htmlFor="image-provider-midjourney">
                  <span><strong>Midjourney</strong><span>Use your Midjourney subscription</span></span>
                  <input id="image-provider-midjourney" type="radio" name="image-provider" value="midjourney" checked={midjourneySelected} onChange={() => chooseModel(MIDJOURNEY_MODEL_ID)} aria-controls={midjourneySelected ? "midjourney-controls" : undefined} />
                </label>
                {midjourneySelected ? <div id="midjourney-controls" className="studio-engine-controls">
                  <Field label={`Quality · MJ ${mjVersion}`} htmlFor="mj-hd"><select id="mj-hd" className={fieldClass} value={mjHd ? "hd" : "sd"} onChange={(event) => setMjHd(event.target.value === "hd")}><option value="sd">SD · Standard</option><option value="hd">HD · High detail</option></select></Field>
                  <p className="text-xs text-muted-foreground">4 images per job · {lab ? "Saved in generation order." : `up to ${effectiveMjMaxKeep} kept.`} {mjHd ? "HD uses more plan hours. " : ""}{midjourneyConnected ? "Connected." : midjourneyReady ? "Saved session." : <button type="button" className="text-primary underline" onClick={() => void openMidjourneyLogin()}>Connect Midjourney</button>}</p>
                  <Advanced title="Midjourney options">
                    <Field label="Concurrent jobs" htmlFor="mj-jobs"><select id="mj-jobs" className={fieldClass} value={lanes} onChange={(event) => setLanes(Number(event.target.value))}>{MJ_JOB_CHOICES.map((count) => <option key={count} value={count}>{count}</option>)}</select></Field>
                    <div className="grid grid-cols-2 gap-2"><Field label="Version" htmlFor="mj-version"><input id="mj-version" value={mjVersion} onChange={(event) => setMjVersion(event.target.value)} className={fieldClass} /></Field>{!lab && <Field label="Max kept per job" help="Max kept per job" htmlFor="mj-max-keep"><select id="mj-max-keep" className={fieldClass} value={mjMaxKeep} onChange={(event) => setMjMaxKeep(Number(event.target.value))} disabled={cullingMode === "manual"}>{MJ_MAX_KEEP_CHOICES.map((count) => <option key={count} value={count}>{count}</option>)}</select></Field>}</div>
                    <div className="grid grid-cols-2 gap-2"><Field label="Speed" htmlFor="mj-speed"><select id="mj-speed" className={fieldClass} value={mjSpeed} onChange={(event) => setMjSpeed(event.target.value === "relax" ? "relax" : "fast")}><option value="fast">Fast</option><option value="relax">Relax</option></select></Field><Field label="Stylization" htmlFor="mj-stylize"><select id="mj-stylize" className={fieldClass} value={mjStylize} onChange={(event) => setMjStylize(event.target.value as MidjourneyStylize)}><option value="low">Low ({MJ_STYLIZE.low})</option><option value="medium">Medium ({MJ_STYLIZE.medium})</option><option value="high">High ({MJ_STYLIZE.high})</option></select></Field></div>
                    <div className="grid grid-cols-2 gap-2"><Field label="Weirdness" htmlFor="mj-weird"><input id="mj-weird" type="number" min={0} max={MJ_WEIRD_MAX} value={mjWeird} onChange={(event) => setMjWeird(Number(event.target.value))} className={fieldClass} /></Field><Field label="MJ variety" htmlFor="mj-variety"><input id="mj-variety" type="number" min={0} max={MJ_VARIETY_MAX} step={MJ_VARIETY_STEP} value={mjVariety} onChange={(event) => setMjVariety(Number(event.target.value))} className={fieldClass} /></Field></div>
                    <label className="flex items-center gap-2 text-sm" htmlFor="mj-raw"><Checkbox id="mj-raw" checked={mjRaw} onCheckedChange={(checked) => setMjRaw(checked === true)} />Raw style</label>
                  </Advanced>
                </div> : null}
              </div>
              <div className="studio-panel studio-engine" data-selected={!midjourneySelected}>
                <label className="studio-engine-choice" htmlFor="image-provider-openrouter">
                  <span><strong>OpenRouter</strong><span>Choose a model · pay as you go</span></span>
                  <input id="image-provider-openrouter" type="radio" name="image-provider" value="openrouter" checked={!midjourneySelected} onChange={() => chooseModel(lastOpenRouterModel.current)} aria-controls={!midjourneySelected ? "openrouter-controls" : undefined} />
                </label>
                {!midjourneySelected ? <div id="openrouter-controls" className="studio-engine-controls">
                  <Field label="OpenRouter model · API prices" htmlFor="model"><select id="model" className={fieldClass} value={modelId} onChange={(event) => chooseModel(event.target.value)}>{(["image", "token", "other"] as const).map((group) => { const items = pricedModels.filter((item) => imagePriceGroup(prices.catalog?.models[item.id]) === group); return items.length ? <optgroup key={group} label={group === "image" ? "Per image · lowest first" : group === "token" ? "Token billing · variable image cost" : "Pricing unavailable"}>{items.map((item) => <option key={item.id} value={item.id}>{modelMenuLabel(item, prices.catalog?.models[item.id])}</option>)}</optgroup> : null; })}</select></Field>
                  <PriceStatus {...prices} />
                  <Advanced title="OpenRouter options">
                    <Field label="Parallel images" htmlFor="lanes"><select id="lanes" className={fieldClass} value={lanes} onChange={(event) => setLanes(Number(event.target.value))}>{LANE_CHOICES.map((count) => <option key={count} value={count}>{count}</option>)}</select></Field>
                  </Advanced>
                </div> : null}
              </div>
            </div>
          </fieldset>
          {!lab && <Section title="Culling and export">
            <OutputFolderBar compact folder={folder} invalid={folderMissing} ref={folderPicker} onFolder={(next) => { setFolder(next); setFolderMissing(false); setError(null); }} />
            <UpscaleControl id="upscale-enabled" label="AI upscale before export" checked={upscaleEnabled}
              onChange={saveUpscale} explanation={exportSizeHint(modelId, chosenRatio, upscaleEnabled, mjHd, mjVersion)} />
            <Advanced title="Customize culling and export">
              <Field label="Image selection" htmlFor="culling-mode">
              <select id="culling-mode" className={fieldClass} value={cullingMode} onChange={(event) => {
              const next = event.target.value === "manual" ? "manual" : "auto";
              setCullingMode(next);
              void fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cullingMode: next }) }).catch(() => undefined);
              }}>
              <option value="auto">Automatic quality check</option>
              <option value="manual">Manual · AI judge disabled</option>
              </select>
              </Field>
              {cullingMode === "manual" ? <p className="mt-1 text-xs text-amber-200">Images are not judged automatically. You choose what to keep or reject.</p> : null}
              <div className="text-xs leading-5 text-muted-foreground">
              <p>Safety limit: {midjourneySelected ? `${generationSafetyCap / MJ_IMAGES_PER_JOB} jobs (${generationSafetyCap} images)` : `${generationSafetyCap} images`}. {"Stops sooner when the keep target is reached."}</p>
              <p>{cullingMode === "manual" ? "Manual culling has no AI judging charge." : "Estimated culling cost: $0.002 per image checked. Confirmed charges appear in the batch summary."}</p>
              </div>
            </Advanced>
            <KeywordingPreferences />
          </Section>}
        </div>
        {ratioPreview?.crop ? <p className="px-4 pb-2 text-xs text-amber-200">{chosenRatio} is not native to this model. Generate at {ratioPreview.generated}, then crop to {ratioPreview.requested}.</p> : null}
        <div className="flex flex-col gap-1 px-4 text-sm" role="status">
          {status && !status.openrouter ? <p className="text-amber-200">The OpenRouter API key is required. <button type="button" className="underline" onClick={() => setConnectionsOpen(true)}>Open Connections</button></p> : null}
          {creditsShort ? <p className="text-amber-200">Last reported balance: {status?.photokeyworderCredits} PhotoKeyworder credits. This batch needs {targetCount}. Genesis checks again when you start.</p> : null}
          {customTheme && customPrompt.trim().length < 3 ? <p className="text-muted-foreground">Describe your custom subject, or select a category.</p> : null}
          {error ? <p className="text-red-300">{error}</p> : null}
        </div>
        <footer className="studio-config-footer">
          <div className="min-w-0"><p className="truncate text-sm font-medium text-white" title={subject}>{targetCount} {lab ? "sample images" : "good images"} · {themeIt} · {chosenRatio}</p><p className="text-xs text-muted-foreground">{midjourneySelected ? `Midjourney ${mjHd ? "HD" : "SD"} · your subscription` : `${model?.name} · ${imagePriceText(prices.catalog?.models[modelId])}`}</p><p className="text-xs text-muted-foreground">{lab ? "Compare judges after generation" : <>{cullingMode === "manual" ? "Manual selection" : "Automatic culling"} → PhotoKeyworder{upscaleEnabled ? " → AI upscale" : ""} → JPEG</>}</p></div>
          {currentBatch?.status === "running" || currentBatch?.canResume ? (
            <BatchToggle id="stop-button" batch={currentBatch} action={batchAction} onAction={controlBatch} />
          ) : <Button id="start-button" type="button" className="h-11 shrink-0 bg-primary px-5 font-semibold text-primary-foreground hover:bg-[var(--primary-hover)]" disabled={!canStart} onClick={() => { if (!lab && !folder?.trim()) { setFolderMissing(true); setError(DESTINATION_REQUIRED); void folderPicker.current?.choose(); return; } setConfirmOpen(true); }}>{starting ? "Starting…" : lab ? "Generate sample" : "Start Batch"}</Button>}
        </footer>
      </section>
      <div className="studio-results">
        {jobId ? (
          <BatchWorkspace key={jobId} id={jobId} jobs={jobs} onBatchView={setBatchControl} batchAction={batchAction}
            actionError={batchActionError} revision={batchRevision} onAction={controlBatch} onOpenFolder={(path) => void openFolder(path)} />
        ) : <Overview jobs={jobs} lab={lab} onOpenFolder={(path) => void openFolder(path)} />}
      </div>
      {confirmOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="folder-confirm-title"
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h2 id="folder-confirm-title" className="text-lg font-semibold text-white">
              {lab ? "Generate this sample?" : "Save this batch to"}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {lab ? "Each judge will receive the same saved images. You can choose judges after generation." : "Confirm the destination folder before the first image is generated."}
            </p>
            <p className="mt-4 break-all rounded-lg bg-black px-3 py-3 font-mono text-sm text-primary">
              {lab ? targetCount + " images · " + themeIt + " · " + model?.name : folder}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                id="confirm-start-button"
                type="button"
                className="h-10 bg-primary text-sm font-semibold text-primary-foreground hover:bg-[var(--primary-hover)]"
                disabled={starting}
                onClick={() => void confirmAndStart()}
              >
                {starting ? "Starting…" : lab ? "Generate sample" : "Confirm & Start Batch"}
              </Button>
              {!lab && <Button type="button" variant="outline" className="h-10" onClick={() => void changeFolderFromConfirm()}>
                Change Folder...
              </Button>}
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

function UpscaleControl({ id, label, checked, onChange, explanation }: {
  id: string; label: string; checked: boolean; onChange: (checked: boolean) => void; explanation: string;
}) {
  return (
    <div className="studio-upscale" data-enabled={checked}>
      <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
      <label htmlFor={id}>{label}</label>
      <MenuHelp topic="AI upscale" explanation={explanation} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="studio-panel">
      <h2 className="text-base font-medium text-neutral-100">{title}</h2>
      {children}
    </section>
  );
}

function Advanced({ title, children }: { title: string; children: React.ReactNode }) {
  return <details className="studio-advanced"><summary className="cursor-pointer text-xs text-neutral-300">{title}</summary><div className="mt-3 flex flex-col gap-3">{children}</div></details>;
}

function Field({ label, htmlFor, help, children }: { label: string; htmlFor: string; help?: HelpTopic; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      {help ? <div className="flex items-center gap-1"><Label htmlFor={htmlFor}>{label}</Label><MenuHelp topic={help} /></div> : <Label htmlFor={htmlFor}>{label}</Label>}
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

function Overview({ jobs, lab, onOpenFolder }: { jobs: JobSummary[]; lab: boolean; onOpenFolder: (path: string | null) => void }) {
  return (
    <div className="flex w-full flex-col gap-4">
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-white">{lab ? "Saved samples" : "Recent batches"}</h2>
        {jobs.length === 0 ? lab ? <p className="text-sm text-muted-foreground">Your first sample will appear here after you start generation.</p> : <Workflow /> : (
          <ul className="studio-gallery">
            {jobs.map((job) => (
              <li key={job.id} className="flex gap-3 rounded-xl bg-card p-3">
                <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-black">
                  {job.previewImageId ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/images/${job.previewImageId}`} alt="" className="h-full w-full object-contain" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{job.orderText}</p>
                  <p className="text-xs text-muted-foreground">
                    {job.keptCount}/{job.targetCount} {lab ? "images saved" : "kept"} · {job.status}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Link href={`/jobs/${job.id}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-8")}>
                      View
                    </Link>
                    {!lab && <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => onOpenFolder(job.outputFolder)}>
                      Open folder
                    </Button>}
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
    ["3", "AI upscale (optional)"],
    ["4", "Save Ready JPEGs"],
  ];
  return (
    <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {steps.map(([number, label]) => (
        <li key={number} className="rounded-xl bg-card px-4 py-4">
          <span className="mb-3 grid size-7 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
            {number}
          </span>
          <p className="text-sm text-white">{label}</p>
        </li>
      ))}
    </ol>
  );
}

type BatchAction = "stop" | "resume" | "judge";
type BatchControl = Pick<JobView, "id" | "status" | "canResume" | "finishingStop" | "cullSavedOnly" | "error">;

function BatchToggle({ id, batch, action, onAction }: {
  id: string;
  batch: BatchControl;
  action: BatchAction | null;
  onAction: (action: BatchAction) => Promise<void>;
}) {
  const running = batch.status === "running";
  const savedOnly = batch.status === "paused" && batch.cullSavedOnly;
  const button = (
    <Button
      id={id}
      type="button"
      className={cn("h-10 shrink-0 px-4", running && "bg-red-700 text-white hover:bg-red-600")}
      disabled={Boolean(action) || batch.finishingStop}
      onClick={() => void onAction(running ? "stop" : "resume")}
    >
      {action === "stop" ? "Stopping…" : action === "resume" ? "Resuming…" : running ? "Stop Batch" : savedOnly ? "Resume image check" : "Resume batch"}
    </Button>
  );
  return running ? button : <ExplainedAction topic={savedOnly ? "Check unjudged images" : "Resume batch"}>{button}</ExplainedAction>;
}

function diagnosticsMessage(job: JobView): string {
  if (job.keywordStatus === "awaiting_connection") return "PhotoKeyworder needs you to reconnect. Genesis will then continue with the remaining images automatically.";
  if (job.status === "paused") return "The batch paused because OpenRouter ran out of credits. Add credits and resume to continue.";
  if (job.status === "stopped") {
    if (job.cullSavedOnly && !job.error) return "Genesis checked the saved images. Generation is still stopped.";
    if (job.cullSavedOnly && job.error !== USER_STOP_MESSAGE) return "Genesis could not check every saved image. Images without a verdict are marked Not judged.";
    return "You stopped this batch. Any images already saved are still available here.";
  }
  if (job.status === "running") {
    if (job.cullSavedOnly) return "Genesis is checking the images already saved in this batch.";
    if (job.pipelineStage === "keyword" || job.pipelineStage === "export") return "Genesis is preparing the kept images for delivery.";
    return "Genesis is generating images for this batch.";
  }
  if (job.keywordError || job.keywordStatus === "failed" || job.keywordStatus === "partial") {
    return "Some kept images still need keywording or export. You can retry delivery from this batch.";
  }
  if (job.status === "failed") {
    if (job.images.some((image) => image.verdict === "error" && image.verdictSource === "qa")) {
      return "The batch stopped when the automatic quality check could not finish. Images without a verdict are marked Not judged.";
    }
    if (isMidjourneyModel(job.modelId) && job.generationActivity === "unavailable") {
      return "Genesis could not retrieve the images from Midjourney. Check the Midjourney connection.";
    }
    return job.attemptCount > 0 ? "The batch ended before enough images could be kept." : "Generation stopped before any images were saved. Check the generator connection.";
  }
  return job.cullingMode === "manual" && job.pipelineStage === "generate"
    ? "Generation finished. Choose the images you want to keep, then send them for keywording and export."
    : "This batch finished.";
}

function BatchWorkspace({
  id,
  jobs,
  onBatchView,
  batchAction,
  actionError,
  revision,
  onAction,
  onOpenFolder,
}: {
  id: string;
  jobs: JobSummary[];
  onBatchView: (batch: BatchControl) => void;
  batchAction: BatchAction | null;
  actionError: string | null;
  revision: number;
  onAction: (action: BatchAction) => Promise<void>;
  onOpenFolder: (path: string | null) => void;
}) {
  const router = useRouter();
  const [job, setJob] = useState<JobView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keywording, setKeywording] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspectSize, setInspectSize] = useState<{ width: number; height: number } | null>(null);
  const inspectClose = useRef<HTMLButtonElement>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [upscalingNow, setUpscalingNow] = useState(false);
  const [previewRefresh, setPreviewRefresh] = useState(0);
  const [brokenPreviews, setBrokenPreviews] = useState<Set<string>>(() => new Set());
  const [refreshingCost, setRefreshingCost] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const openPhotoKeyworderAccount = useOpenPhotoKeyworderAccount();

  const load = useCallback(async (refreshCosts = false) => {
    const response = await fetch(`/api/jobs/${id}${refreshCosts ? "?refreshCosts=1" : ""}`, { cache: "no-store" });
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
    onBatchView({ id, status: payload.status, canResume: payload.canResume, finishingStop: payload.finishingStop, cullSavedOnly: payload.cullSavedOnly, error: payload.error });
    setError(null);
    return payload;
  }, [id, onBatchView]);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      const payload = await load().catch(() => null);
      if (stop) return;
      const busy = keywording || upscalingNow || !payload || (
        payload.status === "running" ||
        payload.finishingStop ||
        payload.keywordStatus === "running" ||
        payload.upscale ||
        payload.pipelineStage === "keyword" ||
        payload.pipelineStage === "export"
      );
      timer = setTimeout(() => void tick(), busy ? 1200 : 5000);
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
  }, [load, refreshTick, revision, keywording, upscalingNow]);

  useEffect(() => {
    if (!inspectId) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inspectClose.current?.focus({ preventScroll: true });
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setInspectId(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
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
    setRefreshTick((value) => value + 1);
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
    setRefreshTick((value) => value + 1);
    try {
      const response = await fetch(`/api/jobs/${id}/keyword`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const payload = (await response.json()) as JobView & { error?: string };
      if (!response.ok) {
        setError(payload.error ?? "Keywording did not start.");
        return;
      }
      setJob(payload);
      setRefreshTick((value) => value + 1);
    } catch {
      setError("Keywording did not start.");
    } finally {
      setKeywording(false);
    }
  }

  async function retryCost() {
    setRefreshingCost(true);
    try {
      await load(true);
    } catch {
      // The unavailable state keeps the retry action accessible.
    } finally {
      setRefreshingCost(false);
    }
  }

  if (error && !job) return <p className="text-sm text-white">{error}</p>;
  if (!job) return <p className="text-sm text-neutral-300">Loading the batch…</p>;
  if (job.labSample) return (
    <div className="min-w-0 space-y-3">
      <Link href="/" className="text-sm text-primary underline underline-offset-4">All samples</Link>
      {actionError && <p role="alert" className="text-sm text-red-300">{actionError}</p>}
      <CullingLabPanel job={job} />
    </div>
  );

  const progress = batchProgress(job, folder);
  const kept = job.images.filter((image) => image.verdict === "keep");
  const savedForReview = kept.filter((image) => image.verdictSource === "generation").length;
  const diagnosticsCounts = [
    [savedForReview, "saved for review"],
    [kept.length - savedForReview, "kept"],
    [job.images.filter((image) => image.verdict === "reject").length, "rejected"],
    [job.images.filter((image) => image.verdict === "error" && image.verdictSource === "qa").length, "not judged"],
  ].flatMap(([count, label]) => count ? [`${count} ${label}`] : []).join(" · ");
  const keywordsReady = keptAreKeyworded(job.images);
  const readyToDownload = keywordsReady && keptAreUpscaled(job.images) && !job.keywordError &&
    kept.every(image => image.exportPath && (!job.upscaleEnabled || image.upscaleStatus === "done"));
  const batchSizeHint = (enabled: boolean) => job.brief.ratios.length === 1
    ? exportSizeHint(job.modelId, job.brief.ratios[0].ratio, enabled, job.midjourney?.hd, job.midjourney?.version, job.longSide)
    : "This batch uses multiple aspect ratios. The final JPEG size varies by image.";
  const paused = job.status === "paused";
  const awaitingConnection = job.keywordStatus === "awaiting_connection";
  const manual = job.cullingMode === "manual";
  const costs = job.qualityCosts;
  const cullingActive = job.status === "running" && job.pipelineStage === "generate" && (!manual || job.cullSavedOnly);
  const billingState = paused ? "pending" : refreshingCost || cullingActive ? "updating" : costs?.billingState ?? "unavailable";
  const showConfirmedCost = costs && (billingState === "verified" || (!paused && !cullingActive && costs.chargedRequestCount > 0));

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
        <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl px-4 py-3 text-sm", manual ? "bg-amber-950/50 text-amber-200" : "bg-accent text-primary")}>
          <p className="font-medium">{manual ? "Manual culling · New images will not be judged automatically." : "Automatic culling"}</p>
          {!manual || job.cullSavedOnly || costs ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <p role="status">
              {showConfirmedCost ? (
                <>{billingState === "verified" ? "Culling cost" : "Confirmed culling charges"} <strong className="ml-1 text-sm font-semibold tabular-nums text-foreground">
                  {costs.confirmedUsd > 0 && costs.confirmedUsd < 0.005 ? "< $0.01" : cullingCurrency.format(costs.confirmedUsd)}
                </strong></>
              ) : billingState === "updating" ? "Updating culling cost…"
                : billingState === "pending" ? "Culling cost pending" : "Culling cost unavailable"}
            </p>
            {(billingState === "unavailable" || billingState === "partial") && costs?.canRetry ? (
              <button type="button" className="text-primary underline" aria-label="Retry culling cost" onClick={() => void retryCost()}>Retry</button>
            ) : null}
          </div>
          ) : null}
        </div>
      {actionError ? <p role="alert" className="text-sm text-amber-200">{actionError}</p> : null}
      {paused ? (
        <section className="rounded-2xl border border-primary bg-accent px-4 py-4">
          <p className="font-semibold text-white">Batch paused</p>
          <p className="mt-1 text-sm text-neutral-300">OpenRouter credits ran out. Add credits, then resume this batch.</p>
          <div className="mt-3"><BatchToggle id="resume-paused-batch" batch={job} action={batchAction} onAction={onAction} /></div>
        </section>
      ) : null}
      {awaitingConnection && (
        <section role="status" className="rounded-2xl border border-primary bg-accent px-4 py-4">
          <p className="font-semibold text-white">Keywording paused</p>
          <p className="mt-1 text-sm text-neutral-300">Reconnect your account. Genesis will automatically send only the images that still need keywords.</p>
          <Button type="button" className="mt-3" onClick={openPhotoKeyworderAccount}>Reconnect PhotoKeyworder</Button>
        </section>
      )}
      {!awaitingConnection && job.cullingMode === "manual" && job.status === "stopped" && kept.length > 0 ? (
        <section className="rounded-2xl border border-primary bg-accent px-4 py-4">
          <p className="text-base font-semibold text-white">
            Batch stopped. {kept.length} selected {kept.length === 1 ? "image awaits" : "images await"} keywording and final export.
          </p>
          <p className="mt-1 text-sm text-neutral-300">
            One click sends them to PhotoKeyworder and exports the JPEGs to {job.outputFolder || "the destination folder"}.
          </p>
          <Button
            type="button"
            className="mt-3 h-11 bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-[var(--primary-hover)]"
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
          <p className="text-sm text-muted-foreground">
            {job.targetCount} good images · {job.images[0]?.requestedRatio ?? ""} · {job.modelName}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            id="new-batch-button"
            href="/"
            className={cn(buttonVariants(), "h-10 bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-[var(--primary-hover)]")}
          >
            + New Batch
          </Link>
          <Link
            id="all-batches-button"
            href="/"
            className={cn(buttonVariants({ variant: "outline" }), "h-10 border-neutral-500 bg-[var(--field)] text-sm font-semibold text-white hover:bg-background")}
          >
            All Batches
          </Link>
          <select
            id="batch-switcher"
            aria-label="Recent batches"
            className="h-10 max-w-[260px] rounded-lg border border-border bg-[var(--field)] px-2 text-sm font-medium text-white"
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
          {!awaitingConnection && job.cullingMode === "manual" && job.status !== "running" ? (
            <Button
              id="send-kept-button"
              type="button"
              className="h-10 bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-[var(--primary-hover)]"
              disabled={keywording || job.keywordStatus === "running" || kept.length === 0 || readyToDownload}
              onClick={() => void keyword()}
            >
              Send Kept Images to PhotoKeyworder & Export
            </Button>
          ) : null}
          {(job.status === "running" && (job.pipelineStage === "generate" || job.pipelineStage === "keyword")) ? (
            <UpscaleControl id="batch-upscale-enabled" label="AI upscale" checked={job.upscaleEnabled}
              onChange={(enabled) => void setBatchUpscale(enabled, false)} explanation={batchSizeHint(job.upscaleEnabled)} />
          ) : null}
          {(job.status === "done" || job.status === "stopped") && !job.upscaleEnabled && kept.length > 0 ? (
            <div className="inline-flex items-center gap-1">
              <Button
                id="upscale-now-button"
                type="button"
                className="h-11 px-4 text-base font-semibold"
                disabled={upscalingNow}
                onClick={() => void setBatchUpscale(true, true)}
              >
                Upscale now
              </Button>
              <MenuHelp topic="AI upscale" explanation={batchSizeHint(true)} />
            </div>
          ) : null}
          {job.status === "running" ? (
            <BatchToggle id="stop-button-panel" batch={job} action={batchAction} onAction={onAction} />
          ) : null}
          <Button type="button" variant="outline" className="h-10" onClick={() => onOpenFolder(job.outputFolder)}>
            Open Folder
          </Button>
          <Button type="button" variant="outline" className="h-10" aria-expanded={diagnosticsOpen}
            aria-controls="batch-diagnostics" onClick={() => setDiagnosticsOpen((open) => !open)}>
            {diagnosticsOpen ? "Close Diagnostics" : "View Diagnostics"}
          </Button>
          {brokenPreviews.size > 0 ? (
            <Button type="button" variant="outline" className="h-10" onClick={() => { setBrokenPreviews(new Set()); setPreviewRefresh((value) => value + 1); }}>
              Retry previews
            </Button>
          ) : null}
        </div>
      </div>
      {job.status !== "running" && (job.canResume || job.canJudgeSaved) && !paused ? (
        <div aria-label="Batch recovery" role="group" className="flex flex-wrap items-start gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-4 py-3">
          {job.canResume && <BatchToggle id="stop-button-panel" batch={job} action={batchAction} onAction={onAction} />}
          {job.canJudgeSaved && <ExplainedAction topic="Check unjudged images">
            <Button type="button" variant="outline" className="h-10"
              disabled={Boolean(batchAction) || job.finishingStop || keywording || upscalingNow}
              onClick={() => void onAction("judge")}>
              {batchAction === "judge" ? "Starting check…" : "Check unjudged images"}
            </Button>
          </ExplainedAction>}
        </div>
      ) : null}
      <section id="batch-diagnostics" hidden={!diagnosticsOpen} aria-labelledby="batch-diagnostics-title" className="rounded-2xl border border-border bg-card px-4 py-4">
        <h2 id="batch-diagnostics-title" className="text-base font-semibold">Batch diagnostics</h2>
        <p className="mt-1 text-sm text-foreground">{diagnosticsMessage(job)}</p>
        {diagnosticsCounts ? <p className="mt-2 text-sm text-muted-foreground">{diagnosticsCounts}</p> : null}
        <a href={`/api/jobs/${id}/diagnostics`} className={cn(buttonVariants({ variant: "outline" }), "mt-3")}>
          Download Diagnostics
        </a>
        <a href={`/api/jobs/${id}/diagnostics?format=log`} className={cn(buttonVariants({ variant: "outline" }), "ml-2 mt-3")}>Download Log</a>
      </section>
      <section className="rounded-2xl bg-card px-4 py-3" aria-live="polite">
        {progress.complete ? (
          <p role="status" className="mb-3 text-lg font-semibold tracking-wide text-primary">DONE</p>
        ) : (
          <>
            <p className="mb-3 text-sm text-neutral-300">{progress.stepTitle}</p>
            <div role="progressbar" aria-label="Batch progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} className="mb-2 h-2 overflow-hidden rounded-full bg-[var(--field)]">
              <div className="h-full rounded-full bg-primary" style={{ width: `${progress.percent}%` }} />
            </div>
            <div className="mb-3 flex justify-between text-xs text-muted-foreground">
              <span>Batch progress</span>
              <strong className="text-white">{progress.percent}%</strong>
            </div>
          </>
        )}
        <ol className="flex flex-col gap-2">
          {progress.stages.map((stage, index) => (
            <li key={stage.title} className="grid grid-cols-[22px_1fr] gap-x-2 text-sm">
              <span
                className={cn(
                  "row-span-2 grid size-[22px] place-items-center self-center rounded-full text-[11px]",
                  stage.state === "done" ? "bg-primary text-primary-foreground" : "bg-background text-neutral-200",
                  stage.state === "run" && "outline outline-primary",
                )}
              >
                {index + 1}
              </span>
              <span className="text-neutral-100">{stage.title}</span>
              <span className={cn("text-muted-foreground", stage.state === "done" && "text-primary")}>{stage.detail}</span>
            </li>
          ))}
        </ol>
      </section>
      {job.error && job.error !== USER_STOP_MESSAGE && !paused && !midjourneySignInRequired(job.error) && job.error !== MJ_VERIFICATION_REQUIRED ? (
        <p className="text-sm text-red-300">{job.cullSavedOnly ? "Some saved images could not be checked. See View Diagnostics." : job.error}</p>
      ) : null}
      {job.keywordError && !awaitingConnection ? <p className="text-sm text-red-300">{job.keywordError}</p> : null}
      <div className="flex flex-wrap gap-2">
        {!awaitingConnection && <Button
          id="keyword-button"
          type="button"
          variant={job.cullingMode === "manual" ? "default" : "outline"}
          className={
            job.cullingMode === "manual"
              ? "h-12 bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-[var(--primary-hover)]"
              : undefined
          }
          disabled={job.status === "running" || paused || keywording || job.keywordStatus === "running" || kept.length === 0 || readyToDownload}
          onClick={() => void keyword()}
        >
          {job.keywordError && keywordsReady ? "Retry export" : job.cullingMode === "manual"
            ? "Send Kept Images to PhotoKeyworder & Export"
            : job.keywordStatus === "partial" || job.keywordStatus === "failed"
              ? "Resume keywording"
              : "Send kept images to PhotoKeyworder"}
        </Button>}
        <a
          href={keywordsReady ? `/api/jobs/${id}/csv` : undefined}
          aria-disabled={!keywordsReady}
          className={cn(buttonVariants({ variant: "outline" }), !keywordsReady && "pointer-events-none opacity-50")}
        >
          Download CSV
        </a>
      </div>
      {job.images.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">{emptyBatchMessage(job)}</p>
      ) : (
        <ul className="studio-gallery">
          {job.images.map((image) => {
            const verdict = image.verdict === "reject" && isParserMiss(image.reason) ? "error" : image.verdict;
            const qaFailed = verdict === "error" && image.verdictSource === "qa";
            const judgeLabel = imageJudgeLabel({ ...image, verdict });
            const notJudged = judgeLabel.startsWith("Not judged");
            const step = imageStep(image, job);
            return (
              <li key={image.id} className="overflow-hidden rounded-xl bg-card">
                {verdict === "error" && !qaFailed ? (
                  <div className="flex items-center justify-center bg-black px-3 text-center text-sm text-muted-foreground" style={ratioBox(image.requestedRatio)}>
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
                      loading="lazy"
                      src={`/api/images/${image.id}?v=${previewRefresh}`}
                      alt={image.title || displayedReason({ ...image, verdict })}
                      className={cn("absolute inset-0 h-full w-full object-contain", verdict === "reject" && "opacity-80")}
                      onError={() => setBrokenPreviews((previous) => previous.has(image.id) ? previous : new Set([...previous, image.id]))}
                      onLoad={() => setBrokenPreviews((previous) => {
                        if (!previous.has(image.id)) return previous;
                        const next = new Set(previous); next.delete(image.id); return next;
                      })}
                    />
                    {brokenPreviews.has(image.id) ? (
                      <span role="status" className="absolute inset-0 flex items-center justify-center bg-black/90 px-4 text-sm text-amber-200">
                        Local preview unavailable. Retry previews or view diagnostics.
                      </span>
                    ) : null}
                    <span className="pointer-events-none absolute top-2 right-2 grid size-8 place-items-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100">
                      <ZoomIn className="size-4" aria-hidden />
                    </span>
                  </button>
                )}
                <div className="flex flex-col gap-2 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      className={
                        notJudged
                          ? "border-amber-500/40 bg-amber-950 text-amber-200"
                          : verdict === "keep"
                          ? "border-transparent bg-emerald-800 text-emerald-50"
                          : verdict === "pending"
                            ? "border-transparent bg-amber-700 text-amber-50"
                            : undefined
                      }
                      variant={verdict === "reject" ? "destructive" : "secondary"}
                    >
                      {judgeLabel}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {styleName(image.style)} · {image.requestedRatio}
                      {image.cropped ? ` · cropped from ${image.generateRatio}` : ""}
                    </span>
                  </div>
                  {step ? <p className="text-xs text-primary">{step}</p> : null}
                  <p className={cn("text-sm", notJudged ? "text-amber-200" : "text-neutral-200")}>{displayedReason({ ...image, verdict })}</p>
                  {verdict === "keep" && image.title ? (
                    <div className="flex flex-col gap-1">
                      <p className="text-sm font-semibold text-white">{image.title}</p>
                      {image.description ? <p className="text-sm text-neutral-300">{image.description}</p> : null}
                      {image.keywords && image.keywords.length > 0 ? (
                        <p className="text-xs leading-5 text-muted-foreground">
                          <span className="mr-2 inline-flex rounded-full bg-background px-2 py-0.5 text-[11px] text-neutral-200">
                            {image.keywords.length}
                          </span>
                          {image.keywords.join(", ")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer text-neutral-300">Show prompt</summary>
                    <p className="mt-1 whitespace-pre-wrap text-neutral-300">{image.prompt}</p>
                  </details>
                  {verdict === "reject" || qaFailed ? (
                    <Button type="button" variant="outline" onClick={() => void override(image.id, "keep")}>
                      Keep anyway
                    </Button>
                  ) : null}
                  {verdict === "keep" || qaFailed ? (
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
          <button
            ref={inspectClose}
            type="button"
            aria-label="Close enlarged image and return to thumbnails"
            aria-keyshortcuts="Escape"
            className="block min-h-full min-w-full cursor-zoom-out border-0 bg-transparent p-0"
            onClick={() => setInspectId(null)}
          >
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
          </button>
        </div>
      ) : null}
    </div>
  );
}
