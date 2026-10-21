"use client";

import Link from "next/link";
import { BrandLockup } from "@/components/brand-lockup";

export function SiteHeader({ onLogout }: { onLogout: () => void }) {
  return (
    <header className="border-b border-neutral-800 bg-[#1a1a1a]">
      <div className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <Link href="/" className="text-foreground">
          <BrandLockup />
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
            PhotoKeyworder account active
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="text-sm text-foreground underline underline-offset-4"
          >
            Sign out / Change key
          </button>
        </div>
      </div>
    </header>
  );
}
