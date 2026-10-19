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

  useEffect(() => {
    void fetch("/api/secrets", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: Saved) => {
        setSaved(payload);
        if (SECRET_FIELDS.every((field) => payload[field.id])) setOpen(false);
      })
      .catch(() => setSaved(null));
  }, []);

  async function save() {
    const body: Partial<Record<SecretFieldId, string>> = {};
    for (const field of SECRET_FIELDS) {
      const value = values[field.id].trim();
      if (value) body[field.id] = value;
    }
    if (Object.keys(body).length === 0) {
      setError("Incolla almeno una chiave da salvare.");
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
        setError(payload.error ?? "Non sono riuscito a salvare le chiavi.");
        return;
      }
      setSaved(payload);
      setValues({ openrouter: "", photokeyworder: "" });
      setNotice("Salvate su questo computer. Non le mostro più.");
      onSaved();
    } catch {
      setError("Non sono riuscito a salvare le chiavi.");
    } finally {
      setSaving(false);
    }
  }

  const missing = saved ? SECRET_FIELDS.filter((field) => !saved[field.id]) : SECRET_FIELDS;

  const ready = saved != null && missing.length === 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Chiavi</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <details
          open={open}
          onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
        >
          <summary className="cursor-pointer text-sm">
            {ready ? "Salvate su questo computer" : "OpenRouter e PhotoKeyworder"}
          </summary>
          <div className="mt-4 flex flex-col gap-4">
        <p className="text-sm leading-6 text-muted-foreground">
          OpenRouter paga generazione e cernita. PhotoKeyworder è obbligatorio.
          Le chiavi restano nel profilo utente di questo computer.
        </p>
        {saved == null ? <p className="text-sm">Controllo le chiavi salvate…</p> : null}
        {SECRET_FIELDS.map((field) => (
          <div key={field.id} className="flex flex-col gap-2">
            <Label htmlFor={`secret-${field.id}`}>{field.label}</Label>
            <p className="text-sm text-muted-foreground">{field.hint}</p>
            {saved?.[field.id] ? <p className="text-sm">Salvata su questo computer.</p> : null}
            <Input
              id={`secret-${field.id}`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={saved?.[field.id] ? "Incolla una chiave nuova per sostituirla" : "Incolla la chiave"}
              value={values[field.id]}
              onChange={(event) =>
                setValues((current) => ({ ...current, [field.id]: event.target.value }))
              }
            />
          </div>
        ))}
        {missing.length > 0 && saved ? (
          <p className="text-sm text-destructive">
            Manca {missing.map((field) => field.label).join(" e ")}. Il lotto non parte.
          </p>
        ) : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {notice ? <p className="text-sm">{notice}</p> : null}
        <Button type="button" className="h-10 w-full" disabled={saving} onClick={() => void save()}>
          {saving ? "Salvo…" : "Salva le chiavi"}
        </Button>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
