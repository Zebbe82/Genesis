"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function SiteHeader() {
  const pathname = usePathname();
  const wide = pathname.startsWith("/jobs/");
  return (
    <header>
      <div className={wide ? "w-full px-4 py-5 sm:px-6" : "mx-auto w-full max-w-md px-4 py-5"}>
        <Link href="/" className="text-xl font-medium tracking-tight text-foreground">
          Genesis
        </Link>
      </div>
    </header>
  );
}
