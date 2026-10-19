"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { genesisBridge } from "@/lib/desktop";

export function OutputFolderBar({
  folder,
  onFolder,
}: {
  folder: string | null;
  onFolder: (folder: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose() {
    setError(null);
    const bridge = genesisBridge();
    if (!bridge) {
      setError("La cartella si sceglie nell'app Genesis.");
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
        setError(payload.error ?? "Non riesco a salvare la cartella.");
        return;
      }
      onFolder(payload.outputFolder);
    } catch {
      setError("Non riesco a salvare la cartella.");
    } finally {
      setBusy(false);
    }
  }

  async function open() {
    if (!folder) return;
    const bridge = genesisBridge();
    if (!bridge) {
      setError("La cartella si apre nell'app Genesis.");
      return;
    }
    setError(null);
    const opened = await bridge.openFolder(folder);
    if (!opened) setError("Non riesco ad aprire la cartella.");
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">Cartella</span>
      {folder ? (
        <p className="break-all text-sm text-muted-foreground">{folder}</p>
      ) : (
        <p className="text-sm text-muted-foreground">Scegli la cartella dove salvare i JPEG.</p>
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
          {folder ? "Cambia" : "Scegli"}
        </Button>
        <Button
          id="folder-open"
          type="button"
          variant="outline"
          className="h-10 flex-1"
          disabled={!folder}
          onClick={() => void open()}
        >
          Apri
        </Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
