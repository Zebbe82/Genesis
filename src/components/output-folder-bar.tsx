"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { genesisBridge } from "@/lib/desktop";

export function OutputFolderBar({
  folder,
  onFolder,
  invalid = false,
  promptToken = 0,
}: {
  folder: string | null;
  onFolder: (folder: string) => void;
  invalid?: boolean;
  promptToken?: number;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose() {
    setError(null);
    const bridge = genesisBridge();
    if (!bridge) {
      setError("Choose the folder in the Genesis app.");
      return;
    }
    const picked = await bridge.pickFolder();
    if (!picked) return;
    setBusy(true);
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
      onFolder(payload.outputFolder);
    } catch {
      setError("Could not save the folder.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (promptToken < 1) return;
    void choose();
    // choose is stable enough for an explicit picker prompt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptToken]);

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
    <div className={invalid ? "flex flex-col gap-2 rounded-xl border border-red-500 p-2" : "flex flex-col gap-2"}>
      <span className="text-sm font-medium">Destination folder</span>
      {invalid ? <p className="text-sm text-red-300">Please select a destination folder before starting the batch.</p> : null}
      {folder ? (
        <p className="break-all text-sm text-muted-foreground">{folder}</p>
      ) : (
        <p className="text-sm text-muted-foreground">Choose the folder where the JPEGs should be saved.</p>
      )}
      <div className="flex gap-2">
        <Button
          id="folder-choose"
          type="button"
          variant="outline"
          className="h-10 flex-1"
          disabled={busy}
          onClick={() => void choose()}
        >
          {folder ? "Change" : "Choose"}
        </Button>
        <Button
          id="folder-open"
          type="button"
          variant="outline"
          className="h-10 flex-1"
          disabled={!folder}
          onClick={() => void open()}
        >
          Open
        </Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
