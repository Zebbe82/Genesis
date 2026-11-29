"use client";

import { useImperativeHandle, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { genesisBridge } from "@/lib/desktop";

export type OutputFolderHandle = { choose: () => Promise<void> };

export function OutputFolderBar({
  ref,
  folder,
  onFolder,
  invalid = false,
  compact = false,
}: {
  ref?: Ref<OutputFolderHandle>;
  folder: string | null;
  onFolder: (folder: string) => void;
  invalid?: boolean;
  compact?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose() {
    const bridge = genesisBridge();
    try {
      const picked = await bridge?.pickFolder();
      setError(null);
      if (!bridge) {
        setError("Choose the folder in the Genesis app.");
        return;
      }
      if (!picked) return;
      setBusy(true);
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
      onFolder(payload.outputFolder);
    } catch {
      setError("Could not save the folder.");
    } finally {
      setBusy(false);
    }
  }

  useImperativeHandle(ref, () => ({ choose }));

  async function open() {
    if (!folder) return;
    const bridge = genesisBridge();
    if (!bridge) {
      setError("Open the folder from the Genesis app.");
      return;
    }
    setError(null);
    const opened = await bridge.openFolder(folder);
    if (!opened) setError("Could not open the folder.");
  }

  return (
    <div className={`${compact ? "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1" : "flex flex-col gap-2"} ${invalid ? "rounded-xl border border-red-500 p-2" : ""}`}>
      <span className={compact ? "col-span-2 text-xs font-medium" : "text-sm font-medium"}>Destination folder</span>
      {invalid ? <p className="col-span-2 text-sm text-red-300">Please select a destination folder before starting the batch.</p> : null}
      {folder ? (
        <p title={folder} className={compact ? "truncate text-sm text-muted-foreground" : "break-all text-sm text-muted-foreground"}>{folder}</p>
      ) : (
        <p className="text-xs text-muted-foreground">Choose where to save the JPEGs.</p>
      )}
      <div className="flex gap-2">
        <Button
          id="folder-choose"
          type="button"
          variant="outline"
          className={compact ? "h-8 px-2 text-xs" : "h-10 flex-1"}
          disabled={busy}
          onClick={() => void choose()}
        >
          {folder ? "Change" : "Choose"}
        </Button>
        <Button
          id="folder-open"
          type="button"
          variant="outline"
          className={compact ? "h-8 px-2 text-xs" : "h-10 flex-1"}
          disabled={!folder}
          onClick={() => void open()}
        >
          Open
        </Button>
      </div>
      {error ? <p className="col-span-2 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
