"use client";

import { useEffect, useState } from "react";
import { ConnectionCard } from "@/components/connection-card";
import { Button } from "@/components/ui/button";
import { CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SECRET_FIELDS, type SecretFieldId } from "@/lib/secret-fields";

type Saved = Record<SecretFieldId, boolean>;

export function SecretsPanel({ onSaved }: { onSaved: () => void }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [values, setValues] = useState<Record<SecretFieldId, string>>({
    openrouter: "",
    photokeyworder: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const fields = SECRET_FIELDS.filter((field) => field.id === "openrouter");

  useEffect(() => {
    void fetch("/api/secrets", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: Saved) => {
        setSaved(payload);
        if (payload.openrouter) setOpen(false);
      })
      .catch(() => setSaved(null));
  }, []);

  async function save() {
    const body: Partial<Record<SecretFieldId, string>> = {};
    for (const field of fields) {
      const value = values[field.id].trim();
      if (value) body[field.id] = value;
    }
    if (Object.keys(body).length === 0) {
      setError("Paste at least one key to save.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/secrets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as Saved & { error?: string };
      if (!response.ok) {
        setError(payload.error ?? "Could not save the keys.");
        return;
      }
      setSaved(payload);
      setValues({ openrouter: "", photokeyworder: "" });
      setNotice("Saved on this computer. It will not be shown again.");
      onSaved();
    } catch {
      setError("Could not save the keys.");
    } finally {
      setSaving(false);
    }
  }

  const missing = saved ? fields.filter((field) => !saved[field.id]) : fields;

  const ready = saved?.openrouter === true;

  return (
    <ConnectionCard
      name="OpenRouter"
      status={saved == null ? "Checking key…" : ready ? "Key saved" : "Key required"}
      actions={(
        <Button
          variant="outline"
          type="button"
          aria-expanded={open}
          aria-controls="openrouter-key-form"
          onClick={() => setOpen((previous) => !previous)}
        >
          {open ? "Hide key settings" : ready ? "Change key" : "Add key"}
        </Button>
      )}
    >
      <CardContent id="openrouter-key-form" hidden={!open}>
        <div className="flex flex-col gap-4 border-t border-border pt-4">
          {fields.map((field) => (
            <div key={field.id} className="flex flex-col gap-2">
              <Label htmlFor={`secret-${field.id}`}>{field.label}</Label>
              <p className="text-sm text-muted-foreground">{field.hint}</p>
              <Input
                id={`secret-${field.id}`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={saved?.[field.id] ? "Paste a new key to replace it" : "Paste the key"}
                value={values[field.id]}
                onChange={(event) =>
                  setValues((current) => ({ ...current, [field.id]: event.target.value }))
                }
              />
            </div>
          ))}
          {missing.length > 0 && saved ? (
            <p className="text-sm text-destructive">An OpenRouter key is required to start a batch.</p>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {notice ? <p role="status" className="text-sm">{notice}</p> : null}
          <Button type="button" className="h-10 self-start" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save key"}
          </Button>
        </div>
      </CardContent>
    </ConnectionCard>
  );
}
