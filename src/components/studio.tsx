"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ZoomIn } from "lucide-react";
import { OutputFolderBar } from "@/components/output-folder-bar";
import { SecretsPanel } from "@/components/secrets-panel";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { isParserMiss, shownCullReason } from "@/lib/cull-reason";
import { keptAreKeyworded, keptAreUpscaled } from "@/lib/delivery";
import { CULL_MODEL_LABEL, CULL_USD_PER_CHECK, estimateCost, formatUsd, getModel, modelMenuLabel, previewRatio, resolveModelId } from "@/lib/models";
import { imageCatalog } from "@/lib/providers/catalog";
import { batchProgress, imageStep } from "@/lib/pipeline";
import { MAX_LONG_SIDE, MIN_LONG_SIDE, isRatio } from "@/lib/ratios";
import { CUSTOM_THEME, stockBrief, themeChoices } from "@/lib/themes";
import { cn } from "@/lib/utils";
import type { JobSummary, JobView } from "@/lib/types";

const models = imageCatalog.flatMap((provider) => provider.models);
const themes = themeChoices();
const GOOD_COUNTS = [5, 10, 15, 25, 50, 75, 100, 150, 200, 250] as const;
const LANE_CHOICES = [1, 2, 4] as const;
const LONG_SIDES = [1200, 1250, 1300, 1350, 1400, 1450, 1500] as const;
const FORM_RATIOS = ["3:2", "4:3", "16:9", "1:1", "9:16", "2:3", "21:9"] as const;

const fieldClass =
  "h-9 w-full rounded-lg border border-neutral-700 bg-[#141414] px-2 text-sm text-white outline-none focus-visible:border-neutral-400";

type Status = {
  openrouter: boolean;
  photokeyworder: boolean;
  photokeyworderCredits: number | null;
  photokeyworderNote: string | null;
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

export function Studio({ jobId }: { jobId?: string }) {
  const router = useRouter();
  const [themeIt, setThemeIt] = useState<string>(themes[0]?.it ?? "Christmas");
  const [customPrompt, setCustomPrompt] = useState("");
  const [variety, setVariety] = useState(1);
  const [visualStyle, setVisualStyle] = useState<VisualStyle>("photo");
  const [lighting, setLighting] = useState<Lighting>("auto");
  const [framing, setFraming] = useState<Framing>("auto");
  const [people, setPeople] = useState<People>("auto");
  const [copySpace, setCopySpace] = useState<CopySpace>("auto");
  const [targetCount, setTargetCount] = useState(25);
  const [modelId, setModelId] = useState(resolveModelId(models[0]?.id));
  const [lanes, setLanes] = useState<(typeof LANE_CHOICES)[number]>(2);
  const [compoundKeywords, setCompoundKeywords] = useState(false);
  const [ratio, setRatio] = useState<string>("3:2");
  const [customRatio, setCustomRatio] = useState("32:9");
  const [ratioCustom, setRatioCustom] = useState(false);
  const [longSide, setLongSide] = useState(1500);
  const [folder, setFolder] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  useEffect(() => {
    const saved = window.localStorage.getItem("genesis.modelId");
    const next = resolveModelId(saved);
    setModelId(next);
    if (saved !== next) window.localStorage.setItem("genesis.modelId", next);
    loadStatus();
    void fetch("/api/settings", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { outputFolder?: string | null; compoundKeywords?: boolean }) => {
        setFolder(payload.outputFolder ?? null);
        setCompoundKeywords(payload.compoundKeywords === true);
      })
      .catch(() => {
        setFolder(null);
        setCompoundKeywords(false);
      });
    loadJobs();
  }, [loadJobs]);

  const chosenRatio = ratioCustom ? customRatio.trim() : ratio;
  const model = getModel(modelId) ?? models[0];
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

  async function startJob() {
    if (!model) return;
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
          visualStyle,
          lighting,
          framing,
          people,
          copySpace,
        }),
      });
      const raw = await response.text();
      let payload: { id?: string; error?: string } = {};
      try {
        payload = raw ? (JSON.parse(raw) as { id?: string; error?: string }) : {};
      } catch {
        setError(raw.trim().slice(0, 400) || "Could not start the batch.");
        return;
      }
      if (!response.ok || !payload.id) {
        setError(payload.error || raw.trim().slice(0, 400) || "Could not start the batch.");
        return;
      }
      router.push(`/jobs/${payload.id}`);
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : "";
      setError(message || "Could not start the batch.");
    } finally {
      setStarting(false);
    }
  }

  const keysReady = Boolean(status?.openrouter && status.photokeyworder);
  const creditsShort =
    status?.photokeyworderCredits != null && status.photokeyworderCredits < targetCount;
  const canStart = !starting && Boolean(folder) && subject.length >= 3 && ratioOk && keysReady && !creditsShort;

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

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#1a1a1a] lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-neutral-800 bg-[#202020] lg:h-[calc(100vh-4.5rem)] lg:w-[400px] lg:border-r">
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        {jobId ? (
          <Link href="/" className="text-sm text-white underline underline-offset-4">
            + New Batch / Overview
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
          <Field label="Custom prompt (optional)" htmlFor="custom-prompt">
            <Textarea
              id="custom-prompt"
              value={customPrompt}
              onChange={(event) => setCustomPrompt(event.target.value)}
              placeholder="Leave blank to let Genesis generate varied prompts automatically"
              className="min-h-16 border-neutral-700 bg-[#141414] text-sm text-white"
            />
            <p className="text-xs leading-5 text-neutral-400">
              If left blank, Genesis automatically writes varied prompts on your chosen theme.
            </p>
          </Field>
          <div className="flex flex-col gap-1">
            <Label htmlFor="variety">Prompt variety</Label>
            <input
              id="variety"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={variety}
              onChange={(event) => setVariety(Number(event.target.value))}
              className="w-full accent-neutral-200"
            />
            <div className="flex justify-between text-xs text-neutral-500">
              <span>Similar prompts</span>
              <span>Maximum variety</span>
            </div>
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
          <Field label="OpenRouter Model" htmlFor="model">
            <select
              id="model"
              className={fieldClass}
              value={modelId}
              onChange={(event) => {
                const next = resolveModelId(event.target.value);
                setModelId(next);
                window.localStorage.setItem("genesis.modelId", next);
              }}
            >
              {models.map((item) => (
                <option key={item.id} value={item.id}>
                  {modelMenuLabel(item)}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Parallel lanes" htmlFor="lanes">
              <select
                id="lanes"
                className={fieldClass}
                value={lanes}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setLanes(next === 1 || next === 4 ? next : 2);
                }}
              >
                {LANE_CHOICES.map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </Field>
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
            <Field label="Good images to keep" htmlFor="good-count">
              <select
                id="good-count"
                className={fieldClass}
                value={targetCount}
                onChange={(event) => setTargetCount(Number(event.target.value))}
              >
                {GOOD_COUNTS.map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p className="text-xs text-neutral-400">
            {MIN_LONG_SIDE}–{MAX_LONG_SIDE} px. Extra generations may run so the kept images pass QA.
          </p>
        </Section>

        <Section title="3. Destination & Cost">
          <OutputFolderBar folder={folder} onFolder={setFolder} />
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
          <SecretsPanel onSaved={loadStatus} />
          {cost && model ? (
            <div className="rounded-xl bg-[#262626] px-3 py-3">
              <p className="text-sm font-medium text-white">Estimated Cost Summary</p>
              <p className="mt-1 text-lg text-white">
                about {formatUsd(cost.usd)}
              </p>
              <p className="mt-1 text-xs leading-5 text-neutral-400">
                {targetCount} good images · {model.name} · {lanes} {lanes === 1 ? "lane" : "lanes"}. Generation uses a safety cap of 3×.
                QA culling uses {CULL_MODEL_LABEL}, about {formatUsd(CULL_USD_PER_CHECK)} per check. Variety does not change the price.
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
          <Button
            id="start-button"
            type="button"
            className="h-12 w-full bg-[#d5ead4] text-base font-semibold text-[#142016] hover:bg-[#e7f6e6]"
            disabled={!canStart}
            onClick={() => void startJob()}
          >
            {starting ? "Starting…" : "Start Batch"}
          </Button>
        </div>
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {jobId ? (
          <BatchWorkspace id={jobId} />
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
            onOpenFolder={(path) => void openFolder(path)}
          />
        )}
      </div>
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
                {frame.width} × {frame.height} px → {frame.upWidth} × {frame.upHeight} px ({frame.megapixels} MP) JPEG ready for agencies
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

function BatchWorkspace({ id }: { id: string }) {
  const [job, setJob] = useState<JobView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keywording, setKeywording] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspectSize, setInspectSize] = useState<{ width: number; height: number } | null>(null);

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
    setError(null);
    return payload;
  }, [id]);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      const payload = await load().catch(() => null);
      if (stop || !payload) return;
      if (payload.status === "running" || payload.keywordStatus === "running" || payload.upscale) {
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
  }, [load]);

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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-medium text-white">{job.brief.themeIt}</h1>
        <p className="text-sm text-neutral-400">
          {job.targetCount} good images · {job.images[0]?.requestedRatio ?? ""} · {job.modelName}
        </p>
      </div>
      <section className="rounded-2xl bg-[#262626] px-4 py-3" aria-live="polite">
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
      {job.error ? <p className="text-sm text-red-300">{job.error}</p> : null}
      {job.keywordError && job.keywordStatus !== "done" ? <p className="text-sm text-red-300">{job.keywordError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          id="keyword-button"
          type="button"
          variant="outline"
          disabled={job.status === "running" || keywording || job.keywordStatus === "running" || kept.length === 0 || readyToDownload}
          onClick={() => void keyword()}
        >
          {job.keywordStatus === "partial" || job.keywordStatus === "failed" ? "Resume keywording" : "Send kept images to PhotoKeyworder"}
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
                      alt={image.title || shownCullReason(image.reason)}
                      className={cn("absolute inset-0 h-full w-full object-contain", verdict === "reject" && "opacity-80")}
                    />
                    <span className="pointer-events-none absolute top-2 right-2 grid size-8 place-items-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100">
                      <ZoomIn className="size-4" aria-hidden />
                    </span>
                  </button>
                )}
                <div className="flex flex-col gap-2 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className={verdict === "keep" ? "border-transparent bg-emerald-800 text-emerald-50" : undefined} variant={verdict === "reject" ? "destructive" : "secondary"}>
                      {verdict === "keep" ? "Kept" : verdict === "reject" ? "Rejected" : "Error"}
                    </Badge>
                    <span className="text-xs text-neutral-400">
                      {styleName(image.style)} · {image.requestedRatio}
                      {image.cropped ? ` · cropped from ${image.generateRatio}` : ""}
                    </span>
                  </div>
                  {step ? <p className="text-xs text-[#d7e0d4]">{step}</p> : null}
                  <p className="text-sm text-neutral-200">{shownCullReason(image.reason)}</p>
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
