"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { LabRunView, LabView } from "@/lib/lab-types";
import type { JobView } from "@/lib/types";
import styles from "./culling-lab-panel.module.css";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 9 });
const statusNames = { pending: "Queued", working: "Judging…", keep: "Keep", reject: "Reject", error: "Not judged" };

function elapsed(run: LabRunView) {
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  const seconds = Math.max(0, Math.round((end - Date.parse(run.startedAt)) / 1000));
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function RunSummary({ run }: { run: LabRunView }) {
  const counts = { keep: 0, reject: 0, error: 0, pending: 0, working: 0 };
  for (const result of run.results) counts[result.verdict]++;
  const completed = counts.keep + counts.reject + counts.error;
  const { costs } = run;
  let cost = "Awaiting charge";
  if (costs.requestCount > 0 && costs.complete) cost = usd.format(costs.confirmedUsd);
  else if (costs.chargedRequestCount > 0) cost = `${usd.format(costs.confirmedUsd)} confirmed`;
  else if (run.status !== "running") cost = "Charge unavailable";
  return (
    <div className={styles.summary}>
      <strong>{run.status === "done" ? "Finished" : run.status === "interrupted" ? "Interrupted" : "Judging"} · {completed}/{run.results.length}</strong>
      <span>{counts.keep} kept · {counts.reject} rejected{counts.error > 0 && ` · ${counts.error} not judged`}</span>
      <span>Elapsed {elapsed(run)}</span>
      <span className={styles.charge}>OpenRouter · {cost}</span>
      {costs.unresolvedRequests > 0 && <span>{costs.unresolvedRequests} {costs.unresolvedRequests === 1 ? "charge" : "charges"} unverified</span>}
    </div>
  );
}

export function CullingLabPanel({ job }: { job: JobView }) {
  return <SampleComparison key={job.id} job={job} />;
}

function SampleComparison({ job }: { job: JobView }) {
  const endpoint = `/api/lab/${encodeURIComponent(job.id)}`;
  const [view, setView] = useState<LabView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [revision, setRevision] = useState(0);
  const [starting, setStarting] = useState<string[]>([]);
  const [checkingCosts, setCheckingCosts] = useState(false);
  const [onlyDisagreements, setOnlyDisagreements] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<{ id: string; number: number } | null>(null);
  const comparisonDialog = useRef<HTMLDialogElement>(null);
  const imageDialog = useRef<HTMLDialogElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const closeExpandedButton = useRef<HTMLButtonElement>(null);
  const thumbnailButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let delay = 5000;
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Could not read the culling comparison.");
        const data = await response.json() as LabView;
        if (controller.signal.aborted) return;
        setView(data);
        setLoadError("");
        if (job.status === "running" || data.runs.some(run => run.status === "running" || run.costs.billingState === "updating")) delay = 1200;
        else if (data.ready) return;
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : "Could not read the culling comparison.");
      }
      timer = setTimeout(() => void poll(), delay);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [endpoint, job.status, revision]);

  useEffect(() => {
    if (expanded) {
      comparisonDialog.current?.showModal();
      closeExpandedButton.current?.focus();
    } else {
      comparisonDialog.current?.close();
    }
  }, [expanded]);

  useEffect(() => {
    if (preview) imageDialog.current?.showModal();
    else imageDialog.current?.close();
  }, [preview]);

  const runs = useMemo(() => new Map(view?.runs.map(run => [run.profileId, run])), [view]);
  const columns = useMemo(() => view?.profiles.map(profile => {
    const run = runs.get(profile.id);
    return { profile, run, results: new Map(run?.results.map(result => [result.imageId, result])) };
  }) ?? [], [view, runs]);
  const rows = useMemo(() => view?.images.map((image, index) => {
    const results = columns.map(column => column.results.get(image.id));
    const split = results.some(result => result?.verdict === "keep") && results.some(result => result?.verdict === "reject");
    return { id: image.id, number: index + 1, results, split };
  }) ?? [], [columns, view]);
  const splitCount = rows.filter(row => row.split).length;
  const available = columns.filter(({ profile, run }) => (!run || run.status === "interrupted") && !starting.includes(profile.id));

  async function act(profileIds: string[] | null) {
    if (profileIds) setStarting(current => [...current, ...profileIds]);
    else setCheckingCosts(true);
    setActionError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profileIds ? { profileIds } : { refreshCosts: true }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(typeof data?.error === "string" ? data.error : "The request could not be completed.");
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The request could not be completed.");
    } finally {
      if (profileIds) setStarting(current => current.filter(id => !profileIds.includes(id)));
      else setCheckingCosts(false);
      setRevision(value => value + 1);
    }
  }

  function showImage(id: string, number: number, button: HTMLButtonElement) {
    thumbnailButton.current = button;
    setPreview({ id, number });
  }

  const visibleRows = onlyDisagreements ? rows.filter(row => row.split) : rows;
  const comparison = <>
    <div className={styles.heading}>
      <div>
        <h2>Culling lab</h2>
        <p>{job.orderText} · {job.modelName}</p>
        <p>{view?.ready && rows.length === job.targetCount ? `${rows.length} shared sample images` : `${rows.length} of ${job.targetCount} sample images saved`}</p>
      </div>
      <div className={styles.actions}>
        {view && available.length > 0 && <Button type="button" disabled={!view.ready}
          onClick={() => void act(available.map(({ profile }) => profile.id))}>
          {available.length === columns.length ? "Judge all" : "Judge remaining"}
        </Button>}
        {expanded
          ? <Button ref={closeExpandedButton} type="button" variant="outline" onClick={() => comparisonDialog.current?.close()}>Close expanded view</Button>
          : <Button ref={expandButton} type="button" variant="outline" onClick={() => setExpanded(true)}>Expand comparison</Button>}
      </div>
    </div>
    {loadError && <p role="alert" className={styles.warning}>{loadError}</p>}
    {actionError && <p role="alert" className={styles.warning}>{actionError}</p>}
    {job.error && <p role="status" className={styles.warning}>{job.error}</p>}
    {!view && !loadError && <p role="status">Loading comparison…</p>}
    {view && !view.ready && <p role="status">
      {job.status === "running" ? "Generating the sample. Judging becomes available when generation finishes."
        : job.status === "paused" ? "Sample generation is paused."
        : rows.length === 0 && !job.finishingStop ? "No saved images are available to judge." : "Preparing the saved sample for judging."}
    </p>}
    {view && <>
      <div className={styles.filters}>
        <label><input type="checkbox" checked={onlyDisagreements} onChange={event => setOnlyDisagreements(event.target.checked)} /> Only disagreements ({splitCount})</label>
        {view.runs.some(run => run.costs.canRetry) &&
          <Button type="button" size="sm" variant="outline" disabled={checkingCosts} onClick={() => void act(null)}>
            {checkingCosts ? "Checking charges…" : "Refresh charges"}
          </Button>}
      </div>
      <div className={styles.tableViewport} role="region" aria-label="Judge comparison" tabIndex={0}>
        <table className={styles.matrix}>
          <caption className="sr-only">Culling decisions and OpenRouter charges by judge and reasoning effort</caption>
          <thead><tr>
            <th scope="col">Sample image</th>
            {columns.map(({ profile, run }) => <th scope="col" key={profile.id}>
              <span className={styles.judgeName}>{profile.label}</span>
              <span className={styles.effort}>{profile.effort} reasoning</span>
              {(!run || run.status === "interrupted") && <Button type="button" size="sm" variant="outline"
                aria-label={`${run ? "Resume" : "Judge with"} ${profile.label} ${profile.effort}`}
                disabled={!view.ready || starting.includes(profile.id)} onClick={() => void act([profile.id])}>
                {starting.includes(profile.id) ? "Starting…" : run ? "Resume" : "Judge"}
              </Button>}
              {run && <RunSummary run={run} />}
            </th>)}
          </tr></thead>
          <tbody>
            {visibleRows.map(row => <tr key={row.id} data-split={row.split}>
              <th scope="row">
                <button className={styles.thumbnail} type="button" onClick={event => showImage(row.id, row.number, event.currentTarget)} aria-label={`Enlarge image ${row.number}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/images/${encodeURIComponent(row.id)}`} alt="" loading="lazy" decoding="async" />
                </button>
                <span>Image {row.number}</span>
                {row.split && <span className={styles.split}>Split verdict</span>}
              </th>
              {row.results.map((result, index) => <td key={columns[index].profile.id}>
                {result ? <><span className={styles.verdict} data-verdict={result.verdict}>{statusNames[result.verdict]}</span>
                  {result.reason && <p className={styles.reason}>{result.reason}</p>}</>
                  : <span aria-label="Judge not started" className={styles.empty}>—</span>}
              </td>)}
            </tr>)}
            {visibleRows.length === 0 && <tr><td colSpan={columns.length + 1} className={styles.noRows}>
              {onlyDisagreements ? "No split verdicts yet." : "Waiting for sample images."}
            </td></tr>}
          </tbody>
        </table>
      </div>
    </>}
  </>;

  return <>
    <section className={styles.panel} aria-label="Culling lab">{!expanded && comparison}</section>
    <dialog ref={comparisonDialog} className={styles.expanded} aria-label="Expanded culling comparison"
      onClose={() => { setExpanded(false); requestAnimationFrame(() => expandButton.current?.focus()); }}>
      {expanded && comparison}
    </dialog>
    <dialog ref={imageDialog} className={styles.imageDialog} aria-label={`Preview of image ${preview?.number ?? ""}`}
      onClose={() => { setPreview(null); thumbnailButton.current?.focus({ preventScroll: true }); }}>
      {preview && <button type="button" aria-label="Close image preview" onClick={() => imageDialog.current?.close()}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/api/images/${encodeURIComponent(preview.id)}`} alt={`Sample image ${preview.number}`} />
      </button>}
    </dialog>
  </>;
}
