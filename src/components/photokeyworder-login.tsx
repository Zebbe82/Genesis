"use client";

import { useState } from "react";
import { BrandLockup } from "@/components/brand-lockup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function PhotoKeyworderLogin({ onSuccess }: { onSuccess: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function enter() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/photokeyworder/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(payload?.error ?? "PhotoKeyworder API key is not valid. Check the key at photokeyworder.ai.");
        return;
      }
      setToken("");
      onSuccess();
    } catch {
      setError("Cannot reach PhotoKeyworder to check the API key.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-full flex-1 items-center justify-center bg-[#1a1a1a] px-4 py-10">
      <form
        className="flex w-full max-w-md flex-col gap-4 rounded-2xl bg-[#262626] px-5 py-6"
        onSubmit={(event) => {
          event.preventDefault();
          void enter();
        }}
      >
        <BrandLockup size="login" />
        <h1 className="text-2xl font-medium text-white">Sign in with PhotoKeyworder</h1>
        <p className="text-sm leading-6 text-neutral-300">
          Genesis is exclusive to PhotoKeyworder users. Enter your PhotoKeyworder API key to continue.
        </p>
        <div className="flex flex-col gap-2">
          <Label htmlFor="pk-token" className="text-neutral-100">
            API key
          </Label>
          <Input
            id="pk-token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            className="h-10 border-neutral-600 bg-[#1a1a1a] text-white"
          />
        </div>
        {error ? <p className="text-sm text-red-300">{error}</p> : null}
        <Button type="submit" className="h-11 w-full" disabled={saving}>
          {saving ? "Checking…" : "Sign in"}
        </Button>
        <a
          href="https://www.photokeyworder.ai/m/api/"
          target="_blank"
          rel="noreferrer"
          className="text-sm text-neutral-300 underline underline-offset-4"
        >
          Get your API key from the PhotoKeyworder dashboard
        </a>
      </form>
    </div>
  );
}
