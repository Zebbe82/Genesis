"use client";

import { useEffect, useState } from "react";
import { PhotoKeyworderLogin } from "@/components/photokeyworder-login";
import { SiteHeader } from "@/components/site-header";

export function AppFrame({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<"loading" | "in" | "out">("loading");

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/secrets", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { photokeyworder?: boolean }) => {
        if (!cancelled) setAccount(payload.photokeyworder ? "in" : "out");
      })
      .catch(() => {
        if (!cancelled) setAccount("out");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function logout() {
    await fetch("/api/photokeyworder/session", { method: "DELETE" }).catch(() => null);
    setAccount("out");
  }

  if (account === "loading") {
    return (
      <div className="flex min-h-full flex-1 items-center justify-center bg-[#1a1a1a] px-4">
        <p className="text-sm text-neutral-300">Controllo l&apos;account PhotoKeyworder…</p>
      </div>
    );
  }

  if (account === "out") {
    return <PhotoKeyworderLogin onSuccess={() => setAccount("in")} />;
  }

  return (
    <>
      <SiteHeader onLogout={() => void logout()} />
      <main className="flex-1">{children}</main>
    </>
  );
}
