"use client";
import { useEffect, useState } from "react";
import { PRICE_REFRESH_MS } from "@/lib/pricing";
import type { PriceCatalog } from "@/lib/pricing";
export function useOpenRouterPrices() {
  const [catalog, setCatalog] = useState<PriceCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void fetch(`/api/prices${revision ? "?refresh=1" : ""}`, { cache: "no-store", signal: abort.signal })
      .then(async (response) => { if (!response.ok) throw new Error("Price catalog unavailable"); return await response.json() as PriceCatalog; })
      .then((value) => { if (!abort.signal.aborted) setCatalog(value); })
      .catch(() => { if (!abort.signal.aborted) setCatalog((previous) => ({ models: Object.fromEntries(Object.entries(previous?.models ?? {}).map(([id, price]) => [id, { ...price, stale: true }])), fetchedAt: previous?.fetchedAt ?? null, error: "OpenRouter prices unavailable." })); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [revision]);
  useEffect(() => { const timer = setInterval(() => setRevision((value) => value + 1), PRICE_REFRESH_MS); return () => clearInterval(timer); }, []);
  return { catalog, loading, refresh: () => { setLoading(true); setRevision((value) => value + 1); } };
}
export function PriceStatus({ catalog, loading, refresh }: ReturnType<typeof useOpenRouterPrices>) {
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span>{loading ? "Loading OpenRouter API prices…" : catalog?.fetchedAt ? `OpenRouter API · ${new Date(catalog.fetchedAt).toLocaleString()}` : "OpenRouter API prices unavailable"}</span><button type="button" className="text-primary underline disabled:opacity-40" disabled={loading} onClick={refresh}>Refresh prices</button>{catalog?.error ? <span className="text-amber-200">{catalog.error}</span> : null}</div>;
}
