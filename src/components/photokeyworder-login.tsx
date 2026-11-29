"use client";

import { useState } from "react";
import { BrandLockup } from "@/components/brand-lockup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { genesisBridge } from "@/lib/desktop";

export type PhotoKeyworderAccountStatus = {
  state: "connected" | "disconnected" | "locked" | "unavailable" | "revoked";
  mode: "paired" | "manual" | null;
  userId: number | null;
  email: string | null;
  credits: number | null;
  balance: "available" | "revoked" | "unavailable" | null;
  lastKnown: { credits: number; checkedAt: number } | null;
};

export function PhotoKeyworderLogin({ account, onChange, onClose }: {
  account: PhotoKeyworderAccountStatus | null;
  onChange: (refreshBalance?: boolean, signedIn?: boolean) => Promise<void>;
  onClose?: () => void;
}) {
  const desktop = Boolean(genesisBridge()?.photoKeyworderAccount);
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checkingBalance, setCheckingBalance] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const connected = account?.state === "connected";
  const busy = saving || checkingBalance || disconnecting;
  const canDisconnect = account?.mode != null || account?.state === "locked";

  async function enter() {
    if (busy) return;
    setSaving(true);
    setError(null);
    try {
      if (desktop) {
        const result = await genesisBridge()?.photoKeyworderAccount?.("connect");
        if (result?.connected) await onChange(true, !result.error);
        if (result?.error) setError(result.error);
        else if (!result?.connected && !result?.cancelled) setError("Could not connect to PhotoKeyworder.");
        return;
      }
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
      await onChange(true, true);
    } catch {
      setError("Could not connect to PhotoKeyworder. Try again.");
    } finally {
      setSaving(false);
      setCancelRequested(false);
    }
  }

  async function cancel() {
    setCancelRequested(true);
    try {
      await genesisBridge()?.photoKeyworderAccount?.("cancel");
    } catch {
      setCancelRequested(false);
      setError("Could not cancel the connection. Try again.");
    }
  }

  async function disconnect() {
    setError(null);
    setDisconnecting(true);
    try {
      if (desktop) {
        const result = await genesisBridge()?.photoKeyworderAccount?.("disconnect");
        if (!result?.disconnected) throw new Error(result?.error);
      } else {
        const response = await fetch("/api/photokeyworder/session", { method: "DELETE", headers: { "Content-Type": "application/json" } });
        if (!response.ok) throw new Error();
      }
      await onChange();
    } catch {
      setError("Could not disconnect this computer. Try again.");
    } finally {
      setDisconnecting(false);
    }
  }

  async function refresh() {
    setCheckingBalance(true);
    setError(null);
    try {
      await onChange(true);
    } catch {
      setError("Could not check the PhotoKeyworder account. Try again.");
    } finally {
      setCheckingBalance(false);
    }
  }

  return (
    <div className={onClose ? "flex justify-center border-b border-border px-4 py-4" :
      "flex min-h-full flex-1 items-center justify-center bg-background px-4 py-10"}>
      <form
        className="flex w-full max-w-md flex-col gap-4 rounded-2xl bg-card px-5 py-6"
        onSubmit={(event) => {
          event.preventDefault();
          void enter();
        }}
      >
        {!onClose && <BrandLockup size="login" />}
        <h1 className="text-xl font-medium text-white">PhotoKeyworder account</h1>
        {connected && (
          <div className="space-y-1 text-sm text-neutral-200">
            <p>{account.email ? `Connected as ${account.email}` : account.mode === "manual" ? "Connected with an API key" : "Connected"}</p>
            {account.credits != null && <p>Available credits: {account.credits.toLocaleString("en-US")}</p>}
            {account.balance === "unavailable" && <p>Current balance unavailable.{account.lastKnown &&
              ` Last reported balance: ${account.lastKnown.credits.toLocaleString("en-US")} credits on ${new Date(account.lastKnown.checkedAt).toLocaleString()}.`}</p>}
          </div>
        )}
        {account?.state === "revoked" && <p role="alert" className="text-sm text-amber-200">Your PhotoKeyworder connection was revoked. Connect your account again.</p>}
        {account?.state === "locked" && <p role="alert" className="text-sm text-amber-200">Unlock your system credential store and check the connection again.</p>}
        {account?.state === "unavailable" && <p role="alert" className="text-sm text-amber-200">Account status is unavailable. Check the connection again.</p>}
        {desktop && (saving || !connected || account.mode === "manual") && (
          <p role={saving ? "status" : undefined} className="text-sm leading-6 text-neutral-300">
            {saving ? "Confirm Connect PK-Genesis in your browser to finish signing in." :
              "Continue in your browser to connect your PhotoKeyworder account."}
          </p>
        )}
        {!desktop && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="pk-token" className="text-neutral-100">API key</Label>
            <Input
              id="pk-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              className="h-10 border-border bg-background text-white"
            />
          </div>
        )}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          {saving ? (desktop ? "Waiting for confirmation…" : "Checking…") :
            desktop && connected && account.mode === "paired" ? "Reconnect account" :
            desktop ? "Connect PhotoKeyworder" : "Sign in"}
        </Button>
        {!desktop && (
          <a
            href="https://www.photokeyworder.ai/m/api/"
            target="_blank"
            rel="noreferrer"
            className="text-sm text-neutral-300 underline underline-offset-4"
          >
            Get your API key from the PhotoKeyworder dashboard
          </a>
        )}
        <div className="flex flex-wrap gap-2">
          {desktop && saving && (
            <Button type="button" variant="outline" disabled={cancelRequested} onClick={() => void cancel()}>Cancel</Button>
          )}
          {(account?.mode || account?.state === "locked" || account?.state === "unavailable") && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void refresh()}>
              {checkingBalance ? "Checking…" : connected ? "Refresh balance" : "Check connection"}
            </Button>
          )}
          {canDisconnect && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void disconnect()}>
              {disconnecting ? "Disconnecting…" : "Disconnect this computer"}
            </Button>
          )}
          {onClose && <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Close</Button>}
        </div>
      </form>
    </div>
  );
}
