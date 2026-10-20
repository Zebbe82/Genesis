"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function SiteHeader({ onLogout }: { onLogout: () => void }) {
  const pathname = usePathname();
  const wide = pathname.startsWith("/jobs/");
  return (
    <header>
      <div
        className={
          wide
            ? "flex w-full flex-wrap items-center justify-between gap-3 px-4 py-5 sm:px-6"
            : "mx-auto flex w-full max-w-md flex-wrap items-center justify-between gap-3 px-4 py-5"
        }
      >
        <Link href="/" className="text-xl font-medium tracking-tight text-foreground">
          Genesis
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
            Account PhotoKeyworder attivo
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="text-sm text-foreground underline underline-offset-4"
          >
            Esci / Cambia chiave
          </button>
        </div>
      </div>
    </header>
  );
}
