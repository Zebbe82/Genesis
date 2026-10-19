"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SecretsPanel } from "@/components/secrets-panel";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { briefIssues, scaleBrief } from "@/lib/brief";
import { MAX_TARGET, estimateCost, previewRatio, suggestModelId } from "@/lib/models";
import { imageCatalog } from "@/lib/providers/catalog";
import {
  MAX_LONG_SIDE,
  MIN_LONG_SIDE,
  PRESET_RATIOS,
  clampLongSide,
  isRatio,
} from "@/lib/ratios";
import type { Brief, JobSummary } from "@/lib/types";

const catalog = imageCatalog.flatMap((provider) =>
  provider.models.map((model) => ({ provider, model })),
);

type Status = {
  openrouter: boolean;
  photokeyworder: boolean;
  photokeyworderCredits: number | null;
  photokeyworderNote: string | null;
};

function money(value: number): string {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
}

const STATUS_LABEL: Record<JobSummary["status"], string> = {
  running: "In corso",
  done: "Finito",
  failed: "Interrotto",
};

export function HomeScreen() {
  const router = useRouter();
  const [orderText, setOrderText] = useState("");
  const [targetCount, setTargetCount] = useState(8);
  const [longSide, setLongSide] = useState(MIN_LONG_SIDE);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [parseSource, setParseSource] = useState<"local" | "openrouter" | null>(null);
  const [parseWarning, setParseWarning] = useState<string | null>(null);
  const [modelId, setModelId] = useState(catalog[0]!.model.id);
  const [status, setStatus] = useState<Status | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [parsing, setParsing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function loadStatus() {
    void fetch("/api/status", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: Status) => setStatus(payload))
      .catch(() => setStatus(null));
  }

  useEffect(() => {
    loadStatus();
    void fetch("/api/jobs", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { jobs: JobSummary[] }) => setJobs(payload.jobs ?? []))
      .catch(() => setJobs([]));
  }, []);

  const issues = brief ? briefIssues(brief, targetCount) : [];
  const estimate = useMemo(() => {
    if (!brief || targetCount < 1) return null;
    return estimateCost(modelId, targetCount);
  }, [brief, modelId, targetCount]);

  const ratioNotes = useMemo(() => {
    if (!brief) return [];
    return brief.ratios.map((item) => ({
      ...item,
      ...previewRatio(modelId, isRatio(item.ratio) ? item.ratio : "3:2"),
    }));
  }, [brief, modelId]);

  async function readOrder() {
    setError(null);
    setParsing(true);
    try {
      const response = await fetch("/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderText, targetCount }),
      });
      const payload = (await response.json()) as {
        error?: string;
        brief?: Brief;
        source?: "local" | "openrouter";
        warning?: string | null;
      };
      if (!response.ok || !payload.brief) {
        setError(payload.error ?? "Non sono riuscito a leggere l'ordine.");
        return;
      }
      setBrief(payload.brief);
      setParseSource(payload.source ?? "local");
      setParseWarning(payload.warning ?? null);
      setModelId(suggestModelId(payload.brief));
    } catch {
      setError("Non sono riuscito a leggere l'ordine. Riprova.");
    } finally {
      setParsing(false);
    }
  }

  async function startJob() {
    if (!brief) return;
    setError(null);
    setStarting(true);
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderText,
          targetCount,
          brief,
          modelId,
          longSide: clampLongSide(longSide),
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
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setError(message || "Non sono riuscito ad avviare il lotto.");
    } finally {
      setStarting(false);
    }
  }

  function updateTarget(next: number) {
    const clamped = Math.min(MAX_TARGET, Math.max(1, next || 1));
    setTargetCount(clamped);
    setBrief((current) => (current ? scaleBrief(current, clamped) : current));
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 sm:px-6">
      <section className="max-w-2xl">
        <h1 className="font-heading text-4xl tracking-tight sm:text-5xl">
          Un ordine, poi il lotto lavora da solo.
        </h1>
        <p className="mt-3 text-base leading-7 text-muted-foreground">
          Scrivi cosa ti serve e quante immagini buone vuoi tenere. Genesis legge
          tema, mix foto/illustrazione, formati e vincoli, genera prompt diversi
          e scarta quelle che non passano la cernita. Il lotto gira su questo
          computer: tieni l&apos;app aperta.
        </p>
      </section>

      <SecretsPanel onSaved={loadStatus} />

      <p id="pk-credits" className="rounded-xl bg-secondary px-4 py-3 text-sm leading-6">
        {!status
          ? "Controllo PhotoKeyworder…"
          : !status.photokeyworder
            ? "Senza il token PhotoKeyworder il lotto non parte."
            : status.photokeyworderNote
              ? status.photokeyworderNote
              : `Credito PhotoKeyworder dopo l'ultima immagine: ${status.photokeyworderCredits}. Per ${targetCount} tenute ne servono almeno ${targetCount}.`}
      </p>

      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-2xl font-normal">Ordine</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="order-text">Cosa ti serve</Label>
            <Textarea
              id="order-text"
              value={orderText}
              onChange={(event) => setOrderText(event.target.value)}
              placeholder="100 immagini di Natale, un po' foto e un po' illustrazioni, qualche banner 32:9"
              className="min-h-28"
            />
          </div>
          <div className="flex flex-col gap-2 sm:max-w-xs">
            <Label htmlFor="target-count">Immagini buone da tenere</Label>
            <Input
              id="target-count"
              type="number"
              min={1}
              max={MAX_TARGET}
              value={targetCount}
              onChange={(event) => updateTarget(Number(event.target.value))}
              className="h-10"
            />
            <p className="text-sm text-muted-foreground">
              Il lotto continua finché non ne restano altrettante dopo la cernita.
              Il tetto è {targetCount * 3} generazioni.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:max-w-xs">
            <Label htmlFor="long-side">Lato lungo</Label>
            <Input
              id="long-side"
              type="number"
              min={MIN_LONG_SIDE}
              max={MAX_LONG_SIDE}
              step={10}
              value={longSide}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (!Number.isFinite(value)) return;
                setLongSide(value);
              }}
              onBlur={() => setLongSide((current) => clampLongSide(current))}
              className="h-10"
            />
            <p className="text-sm text-muted-foreground">
              Da {MIN_LONG_SIDE} a {MAX_LONG_SIDE} pixel. Il file non supera {MAX_LONG_SIDE}.
            </p>
          </div>
          <Button
            id="parse-button"
            type="button"
            size="lg"
            className="h-10 w-full sm:w-fit"
            disabled={parsing || orderText.trim().length < 3}
            onClick={() => void readOrder()}
          >
            {parsing ? "Leggo l'ordine…" : "Leggi l'ordine"}
          </Button>
        </CardContent>
      </Card>

      {brief ? (
        <Card>
          <CardHeader>
            <CardTitle className="font-heading text-2xl font-normal">Lettura</CardTitle>
            <p className="text-sm text-muted-foreground">
              {parseSource === "openrouter" ? "Letta dal modello." : "Lettura locale."}{" "}
              Correggi quello che non torna, poi scegli un solo modello.
            </p>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {parseWarning ? (
              <p className="rounded-lg bg-secondary px-3 py-2 text-sm">{parseWarning}</p>
            ) : null}
            {brief.notes.map((note) => (
              <p key={note} className="text-sm text-muted-foreground">
                {note}
              </p>
            ))}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="theme-it">Tema</Label>
                <Input
                  id="theme-it"
                  value={brief.themeIt}
                  onChange={(event) =>
                    setBrief({ ...brief, themeIt: event.target.value })
                  }
                  className="h-10"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="theme-en">Tema in inglese, per i prompt</Label>
                <Input
                  id="theme-en"
                  value={brief.themeEn}
                  onChange={(event) =>
                    setBrief({ ...brief, themeEn: event.target.value })
                  }
                  className="h-10"
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="photo-count">Foto</Label>
                <Input
                  id="photo-count"
                  type="number"
                  min={0}
                  max={targetCount}
                  value={brief.photoCount}
                  onChange={(event) => {
                    const photoCount = Math.min(
                      targetCount,
                      Math.max(0, Number(event.target.value) || 0),
                    );
                    setBrief({
                      ...brief,
                      photoCount,
                      illustrationCount: targetCount - photoCount,
                    });
                  }}
                  className="h-10"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="illustration-count">Illustrazioni</Label>
                <Input
                  id="illustration-count"
                  type="number"
                  min={0}
                  max={targetCount}
                  value={brief.illustrationCount}
                  onChange={(event) => {
                    const illustrationCount = Math.min(
                      targetCount,
                      Math.max(0, Number(event.target.value) || 0),
                    );
                    setBrief({
                      ...brief,
                      illustrationCount,
                      photoCount: targetCount - illustrationCount,
                    });
                  }}
                  className="h-10"
                />
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <Label>Formati</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setBrief({
                      ...brief,
                      ratios: [
                        ...brief.ratios,
                        { ratio: "16:9", count: 0 },
                      ],
                    })
                  }
                >
                  Aggiungi formato
                </Button>
              </div>
              {brief.ratios.map((item, index) => {
                const preset = PRESET_RATIOS.includes(
                  item.ratio as (typeof PRESET_RATIOS)[number],
                );
                return (
                  <div key={`${item.ratio}-${index}`} className="grid grid-cols-[1fr_5rem_auto] gap-2">
                    <div className="flex flex-col gap-2">
                      <select
                        aria-label={`Formato ${index + 1}`}
                        className="h-10 rounded-lg border border-input bg-transparent px-2 text-sm"
                        value={preset ? item.ratio : "custom"}
                        onChange={(event) => {
                          const next = [...brief.ratios];
                          next[index] = {
                            ...item,
                            ratio: event.target.value === "custom" ? "32:9" : event.target.value,
                          };
                          setBrief({ ...brief, ratios: next });
                        }}
                      >
                        {PRESET_RATIOS.map((ratio) => (
                          <option key={ratio} value={ratio}>
                            {ratio}
                          </option>
                        ))}
                        <option value="custom">Personalizzato</option>
                      </select>
                      {preset ? null : (
                        <Input
                          aria-label={`Rapporto personalizzato ${index + 1}`}
                          value={item.ratio}
                          placeholder="32:9"
                          onChange={(event) => {
                            const next = [...brief.ratios];
                            next[index] = { ...item, ratio: event.target.value };
                            setBrief({ ...brief, ratios: next });
                          }}
                          className="h-10"
                        />
                      )}
                    </div>
                    <Input
                      aria-label={`Quantità formato ${index + 1}`}
                      type="number"
                      min={0}
                      value={item.count}
                      onChange={(event) => {
                        const next = [...brief.ratios];
                        next[index] = {
                          ...item,
                          count: Math.max(0, Number(event.target.value) || 0),
                        };
                        setBrief({ ...brief, ratios: next });
                      }}
                      className="h-10"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        setBrief({
                          ...brief,
                          ratios: brief.ratios.filter((_, itemIndex) => itemIndex !== index),
                        })
                      }
                    >
                      Togli
                    </Button>
                  </div>
                );
              })}
              <Button
                type="button"
                variant="secondary"
                className="w-fit"
                onClick={() => setBrief(scaleBrief(brief, targetCount))}
              >
                Allinea i formati all&apos;obiettivo
              </Button>
            </div>

            <div className="flex flex-col gap-3">
              <Label>Vincoli</Label>
              <label className="flex items-center gap-3 text-sm">
                <Checkbox
                  checked={brief.frames}
                  onCheckedChange={(checked) =>
                    setBrief({ ...brief, frames: checked === true })
                  }
                />
                Cornice su tutti i lati
              </label>
              <label className="flex items-center gap-3 text-sm">
                <Checkbox
                  checked={brief.centralCopyspace}
                  onCheckedChange={(checked) =>
                    setBrief({ ...brief, centralCopyspace: checked === true })
                  }
                />
                Copyspace centrale vuoto
              </label>
              <label className="flex items-center gap-3 text-sm">
                <Checkbox
                  checked={brief.noText}
                  onCheckedChange={(checked) =>
                    setBrief({ ...brief, noText: checked === true })
                  }
                />
                Niente testo nell&apos;immagine
              </label>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {brief ? (
        <Card>
          <CardHeader>
            <CardTitle className="font-heading text-2xl font-normal">Modello</CardTitle>
            <p className="text-sm text-muted-foreground">
              Un solo modello per tutto il lotto. Il nome è quello d&apos;uso, sotto c&apos;è l&apos;id OpenRouter.
            </p>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-3 md:grid-cols-3">
              {catalog.map(({ provider, model }) => {
                const selected = model.id === modelId;
                const recommended =
                  (model.role === "layout" && (brief.frames || brief.centralCopyspace)) ||
                  (model.role === "illustration" &&
                    brief.illustrationCount > brief.photoCount) ||
                  (model.role === "photo" &&
                    brief.photoCount > brief.illustrationCount &&
                    !brief.frames &&
                    !brief.centralCopyspace);
                return (
                  <button
                    key={`${provider.id}:${model.id}`}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setModelId(model.id)}
                    className={`rounded-xl p-4 text-left ring-1 transition ${
                      selected
                        ? "bg-secondary ring-foreground/30"
                        : "ring-foreground/10 hover:bg-muted"
                    }`}
                  >
                    <span className="block font-medium">{model.name}</span>
                    <span className="mt-1 block font-mono text-xs text-muted-foreground">
                      {model.id}
                    </span>
                    <span className="mt-2 block text-sm leading-6">{model.blurb}</span>
                    {recommended ? (
                      <Badge variant="secondary" className="mt-3">
                        Più adatto a questa lettura
                      </Badge>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-2 text-sm leading-6">
              {ratioNotes.map((note) =>
                note.far ? (
                  <p key={note.ratio} className="rounded-lg bg-destructive/10 px-3 py-2 text-destructive">
                    {note.requested} è lontano da quello che questo modello sa emettere
                    (il più vicino è {note.generated}). Mandiamo {note.generated}, poi
                    ritagliamo a {note.requested} sul lato lungo scelto. Una cornice può stringersi.
                  </p>
                ) : note.crop ? (
                  <p key={note.ratio} className="text-muted-foreground">
                    {note.requested} non è nativo (il più vicino è {note.generated}). Mandiamo{" "}
                    {note.generated}, poi ritagliamo a {note.requested} sul lato lungo scelto.
                  </p>
                ) : null,
              )}
            </div>

            {estimate ? (
              <p className="text-sm leading-6">
                Obiettivo {targetCount} tenute. Tetto {estimate.cap} generazioni.
                Se si arriva al tetto, la stima larga è {money(estimate.usd)}.{" "}
                <span className="text-muted-foreground">{estimate.note}</span>
              </p>
            ) : null}

            <p className="text-sm leading-6">
              A cernita finita le tenute vanno a PhotoKeyworder. ZIP e CSV restano
              chiusi finché ogni tenuta ha titolo, descrizione e parole chiave.
            </p>

            {issues.map((issue) => (
              <p key={issue} className="text-sm text-destructive">
                {issue}
              </p>
            ))}
            {error ? <p className="text-sm text-destructive">{error}</p> : null}

            <Button
              id="start-button"
              type="button"
              size="lg"
              className="h-10 w-full sm:w-fit"
              disabled={
                starting ||
                issues.length > 0 ||
                !status?.openrouter ||
                !status.photokeyworder ||
                (status.photokeyworderCredits != null &&
                  status.photokeyworderCredits < targetCount)
              }
              onClick={() => void startJob()}
            >
              {starting ? "Avvio…" : "Avvia il lotto"}
            </Button>
          </CardContent>
        </Card>
      ) : error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-heading text-2xl">Lotti su questa macchina</h2>
        {jobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nessun lotto ancora. Descrivi il primo ordine qui sopra.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {jobs.map((job) => (
              <li key={job.id}>
                <a
                  href={`/jobs/${job.id}`}
                  className="flex flex-col gap-1 rounded-xl px-4 py-3 ring-1 ring-foreground/10 hover:bg-muted sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="line-clamp-2 text-sm">{job.orderText}</span>
                  <span className="shrink-0 text-sm text-muted-foreground">
                    {STATUS_LABEL[job.status]} · {job.keptCount}/{job.targetCount} · {job.modelName}
                    {job.simulation ? " · simulazione" : ""}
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
