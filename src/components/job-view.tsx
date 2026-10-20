"use client";

import { useCallback, useEffect, useState } from "react";
import { ZoomIn } from "lucide-react";
import { OutputFolderBar } from "@/components/output-folder-bar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { isParserMiss, shownCullReason } from "@/lib/cull-reason";
import { keptAreKeyworded, keptAreUpscaled } from "@/lib/delivery";
import { cn } from "cn";
import type { JobView } from "@/lib/types";

const STATUS_LABEL = {
  running: "In corso",
  done: "Finito",
  failed: "Interrotto",
} as const;

function visibleReason(reason: string | null | undefined): string {
  return shownCullReason(reason);
}

export function JobView({ id }: { id: string }) {
  const [job, setJob] = useState<JobView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keywording, setKeywording] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspectSize, setInspectSize] = useState<{ width: number; height: number } | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/jobs/${id}`, { cache: "no-store" });
    if (response.status === 404) {
      setError("Questo lotto non c'è.");
      return null;
    }
    if (!response.ok) {
      setError("Non riesco a leggere il lotto.");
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
      if (payload.status === "running" || payload.keywordStatus === "running") {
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
        setError(payload.error ?? "Keywording non partito.");
        return;
      }
      setJob(payload);
    } catch {
      setError("Keywording non partito.");
    } finally {
      setKeywording(false);
    }
  }

  if (error && !job) {
    return <p className="px-4 py-10 text-sm sm:px-6">{error}</p>;
  }
  if (!job) {
    return <p className="px-4 py-10 text-sm sm:px-6">Carico il lotto…</p>;
  }

  const percent = Math.min(100, Math.round((job.keptCount / Math.max(1, job.targetCount)) * 100));
  const kept = job.images.filter((image) => image.verdict === "keep");
  const keywordsReady = keptAreKeyworded(job.images);
  const agencyReady = keptAreUpscaled(job.images);
  const readyToDownload = keywordsReady && agencyReady;
  const upscale = job.upscale;
  const upscalePercent =
    upscale && upscale.total > 0 ? Math.round((upscale.done / upscale.total) * 100) : 0;

  return (
    <div className="flex w-full flex-col gap-6 px-4 pb-10 sm:px-6">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{STATUS_LABEL[job.status]}</Badge>
          {job.simulation ? <Badge variant="outline">Simulazione</Badge> : null}
          <span className="text-sm text-muted-foreground">{job.modelName}</span>
          <span className="font-mono text-xs text-muted-foreground">{job.modelId}</span>
          <span className="text-sm text-muted-foreground">Lato lungo {job.longSide} px</span>
        </div>
        <h1 className="font-heading text-3xl tracking-tight sm:text-4xl">{job.brief.themeIt}</h1>
        <p className="text-sm leading-6 text-muted-foreground">{job.orderText}</p>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span>
            Tenute {job.keptCount} di {job.targetCount}
          </span>
          <span className="text-muted-foreground">
            Tentativi {job.attemptCount} di {job.safetyCap}
          </span>
        </div>
        <Progress value={percent} />
        {job.status === "done" && job.keptCount < job.targetCount ? (
          <p className="text-sm text-muted-foreground">
            Tetto raggiunto: puoi tenere a mano una scartata, e il lotto riprende se c&apos;è ancora margine.
          </p>
        ) : null}
        {job.status === "running" ? (
          <p className="text-sm text-muted-foreground">
            Il lotto gira su questo computer. Tieni Genesis aperto.
          </p>
        ) : null}
        {job.error ? <p className="text-sm text-destructive">{job.error}</p> : null}
      </div>

      <section className="flex flex-col gap-3 rounded-xl bg-secondary/60 p-4">
        <h2 className="font-heading text-xl">PhotoKeyworder</h2>
        <p className="text-sm leading-6 text-muted-foreground">
          Il keywording è obbligatorio. I JPEG per l&apos;agenzia finiscono nella cartella scelta, dopo
          il keywording e l&apos;ingrandimento locale. Il CSV si apre quando ogni tenuta ha titolo e
          parole chiave.
        </p>
        {job.keywordStatus === "missing_token" ? (
          <p className="text-sm leading-6">Manca il token PhotoKeyworder su questo computer.</p>
        ) : null}
        {job.keywordStatus === "running" || keywording ? (
          <p className="text-sm">Sto scrivendo titoli, descrizioni e parole chiave, poi ingrandisco in locale…</p>
        ) : null}
        {job.keywordStatus === "done" ? (
          <p className="text-sm">
            Keywording completo
            {job.keywordCredits != null ? ` · crediti PhotoKeyworder rimasti circa ${job.keywordCredits}` : ""}.
            Titoli e parole chiave sono in inglese, in ordine di importanza, e scritti nel JPEG ingrandito.
          </p>
        ) : null}
        {job.keywordStatus === "partial" || job.keywordStatus === "failed" ? (
          <p className="text-sm text-destructive">
            {job.keywordError ?? "Keywording incompleto."}
          </p>
        ) : null}
        {job.keywordStatus === "done" && !agencyReady ? (
          <p className="text-sm text-destructive">
            Manca il JPEG ingrandito. Il JPEG piccolo non è il file per l&apos;agenzia.
          </p>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            id="keyword-button"
            type="button"
            className="h-10"
            disabled={
              job.status === "running" ||
              keywording ||
              job.keywordStatus === "running" ||
              kept.length === 0 ||
              readyToDownload
            }
            onClick={() => void keyword()}
          >
            {job.keywordStatus === "partial" || job.keywordStatus === "failed"
              ? "Riprendi il keywording"
              : "Manda le tenute a PhotoKeyworder"}
          </Button>
          <a
            href={keywordsReady ? `/api/jobs/${id}/csv` : undefined}
            aria-disabled={!keywordsReady}
            className={cn(
              buttonVariants({ variant: "outline", size: "lg" }),
              "h-10",
              !keywordsReady && "pointer-events-none opacity-50",
            )}
          >
            Scarica CSV
          </a>
        </div>
        <OutputFolderBar folder={folder} onFolder={setFolder} />
      </section>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      {upscale ? (
        <section
          aria-live="polite"
          className="rounded-xl border border-border bg-card px-4 py-4"
        >
          <div className="mb-3 flex items-center justify-between gap-4">
            <p className="text-base font-medium">Ingrandimento in corso</p>
            <p className="shrink-0 text-sm tabular-nums text-muted-foreground">
              {upscale.done} di {upscale.total}
            </p>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-foreground/80 transition-all"
              style={{ width: `${upscalePercent}%` }}
            />
          </div>
        </section>
      ) : null}

      {job.images.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Ancora nessuna immagine. La prima è in generazione.
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {job.images.map((image) => {
            const verdict = image.verdict === "reject" && isParserMiss(image.reason) ? "keep" : image.verdict;
            return (
            <li key={image.id} className="overflow-hidden rounded-xl border border-border bg-card">
              {verdict === "error" ? (
                <div className="flex aspect-[4/3] w-full items-center justify-center bg-black px-4 text-center text-sm text-muted-foreground">
                  Generazione non riuscita
                </div>
              ) : (
                <button
                  type="button"
                  className="group relative block aspect-[4/3] w-full overflow-hidden bg-black"
                  aria-label="Apri a dimensione reale"
                  onClick={() => {
                    setInspectSize(null);
                    setInspectId(image.id);
                  }}
                >
                  {/* Preview of the generated file, letterboxed in a fixed cell. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/images/${image.id}`}
                    alt={image.title || visibleReason(image.reason) || "Immagine del lotto"}
                    className={`absolute inset-0 h-full w-full object-contain ${verdict === "reject" ? "opacity-80" : ""}`}
                  />
                  <span className="pointer-events-none absolute top-2 right-2 flex size-8 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                    <ZoomIn className="size-4" aria-hidden />
                  </span>
                </button>
              )}
              <div className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={verdict === "keep" ? "default" : verdict === "reject" ? "destructive" : "outline"}
                    className={verdict === "keep" ? "border-transparent bg-emerald-800 text-emerald-50" : undefined}
                  >
                    {verdict === "keep" ? "Tenuta" : verdict === "reject" ? "Scartata" : "Errore"}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {image.style === "photo" ? "Foto" : "Illustrazione"} · {image.requestedRatio}
                    {image.cropped ? ` · ritaglio da ${image.generateRatio}` : ""}
                    {image.verdictSource === "override" ? " · a mano" : ""}
                  </span>
                </div>
                {image.cullDefects.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {image.cullDefects.map((defect) => defect.title).join(" · ")}
                  </p>
                ) : null}
                <p className="text-sm leading-6">{visibleReason(image.reason)}</p>
                {image.title ? (
                  <div className="text-sm leading-6">
                    <p className="font-medium">{image.title}</p>
                    {image.description ? (
                      <p className="text-muted-foreground">{image.description}</p>
                    ) : null}
                    {image.keywords ? (
                      <p className="mt-1 text-muted-foreground">{image.keywords.join(", ")}</p>
                    ) : null}
                  </div>
                ) : null}
                {verdict === "reject" ? (
                  <Button type="button" variant="outline" onClick={() => void override(image.id, "keep")}>
                    Tieni comunque
                  </Button>
                ) : null}
                {verdict === "keep" ? (
                  <Button type="button" variant="ghost" onClick={() => void override(image.id, "reject")}>
                    Scarta comunque
                  </Button>
                ) : null}
                <details className="text-xs leading-5 text-muted-foreground">
                  <summary className="cursor-pointer">Prompt in inglese</summary>
                  <p className="mt-2">{image.prompt}</p>
                </details>
              </div>
            </li>
            );
          })}
        </ul>
      )}

      {inspectId ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Immagine a dimensione reale"
          className="fixed inset-0 z-50 overflow-auto bg-black"
        >
          <div className="sticky top-0 z-10 flex justify-end p-3">
            <button
              type="button"
              className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-black"
              onClick={() => setInspectId(null)}
            >
              Chiudi
            </button>
          </div>
          {/* Native pixels of the engine file. No CSS scale, not the 4x JPEG. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/images/${inspectId}?source=engine`}
            alt="File generato, a dimensione reale"
            className="mx-auto block max-w-none"
            style={
              inspectSize
                ? { width: inspectSize.width, height: inspectSize.height }
                : undefined
            }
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
