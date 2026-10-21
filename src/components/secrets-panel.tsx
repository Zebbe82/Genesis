"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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

  const ready = saved != null && missing.length === 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>OpenRouter API Key</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <details
          open={open}
          onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
        >
          <summary className="cursor-pointer text-sm">
            {ready ? "Saved on this computer" : "OpenRouter API Key"}
          </summary>
          <div className="mt-4 flex flex-col gap-4">
        <p className="text-sm leading-6 text-muted-foreground">
          OpenRouter pays for generation and culling. The key stays in this computer's user profile.
        </p>
        {saved == null ? <p className="text-sm">Checking the saved key…</p> : null}
        {fields.map((field) => (
          <div key={field.id} className="flex flex-col gap-2">
            <Label htmlFor={`secret-${field.id}`}>{field.label}</Label>
            <p className="text-sm text-muted-foreground">{field.hint}</p>
            {saved?.[field.id] ? <p className="text-sm">Saved on this computer.</p> : null}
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
          <p className="text-sm text-destructive">
            Missing {missing.map((field) => field.label).join(" and ")}. The batch will not start.
          </p>
        ) : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {notice ? <p className="text-sm">{notice}</p> : null}
        <Button type="button" className="h-10 w-full" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save key"}
        </Button>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
