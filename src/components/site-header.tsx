"use client";

import Link from "next/link";
import { BrandLockup } from "@/components/brand-lockup";

export function SiteHeader({ developerEdition, accountActive, onAccountClick }: {
  developerEdition: boolean;
  accountActive: boolean;
  onAccountClick: () => void;
}) {
  return (
    <header className="border-b border-neutral-800 bg-background">
      <div className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/" className="text-foreground">
            <BrandLockup />
          </Link>
          {developerEdition && (
            <span className="rounded-full border border-sky-400/50 bg-sky-400/10 px-2.5 py-1 text-xs font-medium text-sky-200">
              Developer edition
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {accountActive && (
            <span className="rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
              PhotoKeyworder account active
            </span>
          )}
          <button
            type="button"
            onClick={onAccountClick}
            className="text-sm text-foreground underline underline-offset-4"
          >
            {accountActive ? "Manage account" : "Connect PhotoKeyworder"}
          </button>
        </div>
      </div>
    </header>
  );
}
