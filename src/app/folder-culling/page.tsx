"use client";

import { WorkflowNavigation } from "@/components/workflow-navigation";
import { ExplainedAction } from "@/components/menu-help";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { genesisBridge } from "@/lib/desktop";
import type { FolderView, folderHistory } from "@/lib/folder-culling";
import type { FolderMode } from "@/lib/folder-files";

type History = ReturnType<typeof folderHistory>;
const historyDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function historyLabel(row: History[number]) {
  const folder = row.root.split(/[\\/]/).filter(Boolean).at(-1) || row.root;
  const date = row.createdAt ? historyDate.format(new Date(row.createdAt)) : `Earlier scan #${row.scanNumber}`;
  return `${folder} · ${date} · ${row.imageCount} ${row.imageCount === 1 ? "image" : "images"}`;
}
async function invoke<T>(action: string, id?: string, mode?: FolderMode, page?: number, itemId?: string): Promise<T> {
  const bridge = genesisBridge()?.folderCulling;
  if (!bridge) throw new Error("Open Genesis for Windows to check a local folder.");
  const result = await bridge({ action, id, mode, page, itemId });
  if (result && typeof result === "object" && "error" in result) throw new Error(String(result.error));
  return result as T;
}
const money = (value: number) => value > 0 && value < 0.005 ? "< $0.01" : "$" + value.toFixed(2);

export default function FolderCullingPage() {
  const [history, setHistory] = useState<History>([]);
  const historyOptions = useMemo(() => {
    const labels = history.map(historyLabel);
    const repeated = new Set<string>();
    const seen = new Set<string>();
    for (const label of labels) {
      if (seen.has(label)) repeated.add(label);
      seen.add(label);
    }
    return history.map((row, index) => ({
      ...row, label: repeated.has(labels[index]) ? `${labels[index]} · Scan #${row.scanNumber}` : labels[index],
    }));
  }, [history]);
  const [view, setView] = useState<FolderView | null>(null);
  const [mode, setMode] = useState<FolderMode>("recycle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const select = useCallback(async (action: string, id?: string, selectedMode?: FolderMode, page = 0, itemId?: string) => {
    const ticket = ++sequence.current;
    setBusy(true);
    try {
      const result = await invoke<FolderView | null>(action, id, selectedMode, page, itemId);
      if (ticket !== sequence.current || !result) return;
      setView(result); setMode(result.mode); setError("");
      if (action === "scan") setHistory(await invoke<History>("list"));
    } catch (e) { if (ticket === sequence.current) setError(e instanceof Error ? e.message : "Folder unavailable."); }
    finally { if (ticket === sequence.current) setBusy(false); }
  }, []);
  useEffect(() => {
    let active = true;
    void invoke<History>("list").then(rows => {
      if (!active) return;
      setHistory(rows);
      if (rows[0] && !sequence.current) void select("view", rows[0].id);
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [select]);
  const id = view?.id, page = view?.page ?? 0;
  const polling = view?.busy || view?.cost.billingState === "updating";
  useEffect(() => {
    if (!id || !polling) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      const ticket = sequence.current;
      try {
        const latest = await invoke<FolderView>("view", id, undefined, page);
        if (active && ticket === sequence.current) setView(latest);
      } catch { if (active) setError("Could not refresh this folder batch."); }
      if (active) timer = setTimeout(tick, 1400);
    }
    timer = setTimeout(tick, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [id, polling, page]);

  const counts = view?.counts;
  return <section className="mx-auto max-w-6xl space-y-5 p-5">
    <WorkflowNavigation folder />
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Review images in a folder</h1>
        <p className="text-sm text-muted-foreground">Check existing JPEG, PNG, WebP, AVIF and TIFF images. Files already judged on this computer are skipped.</p></div>
      <Button disabled={busy} onClick={() => void select("scan")}>Choose folder</Button>
    </div>
    {history.length > 0 && <label className="grid gap-1 text-sm">Folder history
      <select className="rounded border border-border bg-card p-2" value={id ?? ""} disabled={busy}
        onChange={e => void select("view", e.target.value)}>
        {historyOptions.map(row => <option key={row.id} title={row.root} value={row.id}>{row.label}</option>)}
      </select></label>}
    {error && <p role="alert" className="text-amber-200">{error}</p>}
    {view && counts && <><div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <p className="break-all font-semibold">{view.root}</p>
      <p>{counts.total} {counts.total === 1 ? "image" : "images"} · {counts.kept} kept · {counts.rejected} rejected · {counts.unjudged} not judged · {counts.moved} moved</p>
      <p className="text-sm text-muted-foreground"><strong className="text-foreground">{counts.pending} to check</strong> · {counts.skipped} already judged · skipped free of charge</p>
      <Progress aria-label="Images checked" max={counts.total} value={counts.total-counts.pending} />
      <p role="status">{view.status === "done" ? "DONE" : view.status === "running" ? "Checking images…" : view.status === "paused" ? "Paused" : "Ready"}</p>
      {view.message && <p className="text-amber-200">{view.message}</p>}
      {(view.status === "ready" || view.status === "paused") && <label className="grid gap-1 text-sm">Move rejected images to
        <select className="max-w-md rounded border border-border bg-background p-2" value={mode} onChange={e => setMode(e.target.value as FolderMode)}>
          <option value="recycle">Windows Recycle Bin</option><option value="folder">_Rejected batch subfolder</option>
        </select></label>}
      {mode === "folder" && <p className="text-xs text-muted-foreground">Rejected originals are filed under _Rejected in a separate folder for this batch.</p>}
      {mode === "recycle" && <p className="text-xs text-muted-foreground">Files restored from the Recycle Bin return to the _Rejected subfolder for this batch.</p>}
      {view.status === "ready" && <p className="text-sm">{counts.pendingUnique} unique {counts.pendingUnique === 1 ? "image" : "images"} to check · Estimated culling cost {money(counts.pendingUnique * 0.002)}. Kept and unjudged files stay here.</p>}
      {view.cost.requestCount > 0 && <p className="text-sm">{view.cost.chargedRequestCount
        ? (view.cost.complete ? "Culling cost " : "Confirmed culling charges ") + money(view.cost.confirmedUsd)
        : "Culling charges awaiting confirmation"}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void genesisBridge()?.openFolder(view.root)}>Open folder</Button>
        {view.status === "ready" && <Button disabled={busy} onClick={() => void select("start", id, mode)}>Start culling</Button>}
        {view.busy && <Button variant="outline" disabled={busy} onClick={() => void select("pause", id)}>Pause</Button>}
        {view.status === "paused" && <Button disabled={busy} onClick={() => void select("resume", id, mode)}>Resume</Button>}
        {!view.busy && counts.unjudged > 0 && <ExplainedAction topic="Check unjudged images">
          <Button variant="outline" disabled={busy} onClick={() => void select("retry", id, mode)}>Check unjudged images</Button>
        </ExplainedAction>}
      </div></div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {view.items.map(item => <li key={item.id} className="rounded-lg border border-border bg-card p-3">
          {item.thumbnail > 0 && <Image alt="" width={320} height={240} unoptimized loading="lazy" className="mb-2 h-32 w-full object-contain" src={`/api/folder-culling/preview/${item.id}`} />}
          <p className="break-all text-sm font-medium">{item.name}</p>
          <p className="text-sm text-primary">{{ pending:"Waiting", keep:"Kept", reject:"Rejected", unjudged:"Not judged", skipped:"Already judged · skipped" }[item.verdict]}</p>
          <p className="text-xs text-muted-foreground">{item.reason}</p>
          {item.verdict === "unjudged" && item.thumbnail > 0 && !view.busy && <div className="mt-2 flex flex-wrap gap-2">
            <Button disabled={busy} variant="outline" onClick={() => void select("keep", id, mode, page, item.id)}>Keep anyway</Button>
            <Button disabled={busy} variant="outline" onClick={() => void select("reject", id, mode, page, item.id)}>Reject anyway</Button>
          </div>}
          {item.disposition === "blocked" && <p className="text-xs text-amber-200">Move needs attention</p>}
        </li>)}
      </ul>
      {counts.total > 24 && <nav aria-label="Folder result pages" className="flex items-center gap-3">
        <Button variant="outline" disabled={busy || page === 0} onClick={() => void select("view", id, undefined, page-1)}>Previous</Button>
        <span>{page+1} / {Math.ceil(counts.total/24)}</span>
        <Button variant="outline" disabled={busy || (page+1)*24 >= counts.total} onClick={() => void select("view", id, undefined, page+1)}>Next</Button>
      </nav>}</>}
  </section>;
}
