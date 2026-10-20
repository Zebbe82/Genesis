"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { OutputFolderBar } from "@/components/output-folder-bar";
import { SecretsPanel } from "@/components/secrets-panel";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatUsd, getModel, modelMenuLabel, previewRatio, resolveModelId } from "@/lib/models";
import { imageCatalog } from "@/lib/providers/catalog";
import { MAX_LONG_SIDE, MIN_LONG_SIDE, PRESET_RATIOS, isRatio } from "@/lib/ratios";
import { CUSTOM_THEME, stockBrief, themeChoices } from "@/lib/themes";
import type { JobSummary } from "@/lib/types";

const models = imageCatalog.flatMap((provider) => provider.models);
const themes = themeChoices();
const GOOD_COUNTS = [5, 10, 15, 25, 50, 75, 100, 150, 200, 250] as const;
const LANE_CHOICES = [1, 2, 4] as const;
const LONG_SIDES = [1200, 1250, 1300, 1350, 1400, 1450, 1500] as const;

const fieldClass =
  "h-10 w-full rounded-lg border border-border bg-input px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

type Status = {
  openrouter: boolean;
  photokeyworder: boolean;
  photokeyworderCredits: number | null;
  photokeyworderNote: string | null;
};

const STATUS_LABEL: Record<JobSummary["status"], string> = {
  running: "In corso",
  done: "Finito",
  failed: "Interrotto",
};

export function HomeScreen() {
  const router = useRouter();
  const [themeIt, setThemeIt] = useState<string>(themes[0]?.it ?? "Natale");
  const [customPrompt, setCustomPrompt] = useState("");
  const [variety, setVariety] = useState(1);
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
    void fetch("/api/jobs", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { jobs: JobSummary[] }) => setJobs(payload.jobs ?? []))
      .catch(() => setJobs([]));
  }, []);

  const chosenRatio = ratioCustom ? customRatio.trim() : ratio;
  const model = getModel(modelId) ?? models[0];
  const subject =
    themeIt === CUSTOM_THEME ? customPrompt.trim() : themeIt;
  const ratioOk = isRatio(chosenRatio);
  const ratioPreview = useMemo(() => {
    if (!model || !ratioOk) return null;
    return previewRatio(model.id, chosenRatio);
  }, [model, chosenRatio, ratioOk]);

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
        setError(payload.error ?? "Non riesco a salvare le parole chiave.");
        return;
      }
      setCompoundKeywords(payload.compoundKeywords === true);
    } catch {
      setCompoundKeywords(previous);
      setError("Non riesco a salvare le parole chiave.");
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
      illustration: model.role === "illustration",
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
        }),
      });
      const raw = await response.text();
      let payload: { id?: string; error?: string } = {};
      try {
        payload = raw ? (JSON.parse(raw) as { id?: string; error?: string }) : {};
      } catch {
        setError(raw.trim().slice(0, 400) || "Non sono riuscito ad avviare il lotto.");
        return;
      }
      if (!response.ok || !payload.id) {
        setError(payload.error || raw.trim().slice(0, 400) || "Non sono riuscito ad avviare il lotto.");
        return;
      }
      router.push(`/jobs/${payload.id}`);
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : "";
      setError(message || "Non sono riuscito ad avviare il lotto.");
    } finally {
      setStarting(false);
    }
  }

  const keysReady = Boolean(status?.openrouter && status.photokeyworder);
  const creditsShort =
    status?.photokeyworderCredits != null && status.photokeyworderCredits < targetCount;
  const canStart =
    !starting &&
    Boolean(folder) &&
    subject.length >= 3 &&
    ratioOk &&
    keysReady &&
    !creditsShort;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 pb-10">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="theme">Tema</Label>
            <select
              id="theme"
              className={fieldClass}
              value={themeIt}
              onChange={(event) => setThemeIt(event.target.value)}
            >
              {themes.map((theme) => (
                <option key={theme.it} value={theme.it}>
                  {theme.it}
                </option>
              ))}
            </select>
          </div>

          {themeIt === CUSTOM_THEME ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="custom-prompt">Prompt</Label>
              <Textarea
                id="custom-prompt"
                value={customPrompt}
                onChange={(event) => setCustomPrompt(event.target.value)}
                placeholder="Un mercato di Natale al tramonto"
                className="min-h-24 bg-input"
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <Label htmlFor="variety">Varietà</Label>
            <input
              id="variety"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={variety}
              onChange={(event) => setVariety(Number(event.target.value))}
              className="w-full accent-foreground"
            />
            <div className="flex justify-between gap-3 text-xs text-muted-foreground">
              <span>Prompt simili</span>
              <span>Varietà massima</span>
            </div>
            <p className="text-sm text-muted-foreground">
              Cambia soggetti, luce e inquadrature. Il prezzo a immagine resta quello del modello.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="good-count">Immagini buone</Label>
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
            <p className="text-sm text-muted-foreground">Può servire più di una generazione.</p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="lanes">Generazioni insieme</Label>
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
            <p className="text-sm text-muted-foreground">
              Ogni slot usa un prompt diverso. In fondo al lotto non si generano immagini in più.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="model">Modello</Label>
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
            {model ? <p className="text-sm text-muted-foreground">{model.priceNote}</p> : null}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="keywords">Parole chiave</Label>
            <select
              id="keywords"
              className={fieldClass}
              value={compoundKeywords ? "1" : "0"}
              onChange={(event) => void saveKeywordStyle(event.target.value === "1")}
            >
              <option value="0">Parole singole</option>
              <option value="1">Parole composte</option>
            </select>
            <p className="text-sm text-muted-foreground">
              {compoundKeywords ? "Esempio: shopping mall." : "Esempio: shopping, mall."}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="ratio">Rapporto</Label>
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
              {PRESET_RATIOS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
              <option value="custom">Personalizzato</option>
            </select>
            {ratioCustom ? (
              <input
                id="custom-ratio"
                aria-label="Rapporto personalizzato"
                value={customRatio}
                placeholder="32:9"
                onChange={(event) => setCustomRatio(event.target.value)}
                className={fieldClass}
              />
            ) : null}
            {ratioPreview?.far ? (
              <p className="text-sm text-destructive">
                {ratioPreview.requested} è lontano da quello che questo modello sa emettere (il più
                vicino è {ratioPreview.generated}). Mandiamo {ratioPreview.generated}, poi ritagliamo
                a {ratioPreview.requested}.
              </p>
            ) : ratioPreview?.crop ? (
              <p className="text-sm text-muted-foreground">
                {ratioPreview.requested} non è nativo (il più vicino è {ratioPreview.generated}).
                Mandiamo {ratioPreview.generated}, poi ritagliamo a {ratioPreview.requested}.
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="long-side">Lato lungo</Label>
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
            <p className="text-sm text-muted-foreground">
              Da {MIN_LONG_SIDE} a {MAX_LONG_SIDE} pixel.
            </p>
          </div>

          <OutputFolderBar folder={folder} onFolder={setFolder} />

          {model ? (
            <p className="text-sm">
              Stima {model.priceIsEstimate ? "circa " : ""}
              {formatUsd(model.usdPerImage)} a immagine.
            </p>
          ) : null}

          {status && !status.openrouter ? (
            <p className="text-sm text-destructive">Serve la chiave OpenRouter.</p>
          ) : null}
          {creditsShort ? (
            <p className="text-sm text-destructive">
              Credito PhotoKeyworder dopo l&apos;ultima immagine: {status?.photokeyworderCredits}. Per{" "}
              {targetCount} tenute ne servono almeno {targetCount}.
            </p>
          ) : null}
          {status?.photokeyworderNote ? (
            <p className="text-sm text-muted-foreground">{status.photokeyworderNote}</p>
          ) : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <Button
            id="start-button"
            type="button"
            size="lg"
            className="h-11 w-full"
            disabled={!canStart}
            onClick={() => void startJob()}
          >
            {starting ? "Avvio…" : "Avvia"}
          </Button>
        </CardContent>
      </Card>

      <SecretsPanel onSaved={loadStatus} />

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Lotti su questa macchina</h2>
        {jobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nessun lotto ancora.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {jobs.map((job) => (
              <li key={job.id}>
                <a
                  href={`/jobs/${job.id}`}
                  className="flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 hover:bg-muted"
                >
                  <span className="line-clamp-2 text-sm">{job.orderText}</span>
                  <span className="text-sm text-muted-foreground">
                    {STATUS_LABEL[job.status]} · {job.keptCount}/{job.targetCount} · {job.modelName}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
