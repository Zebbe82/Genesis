import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="border-b border-border/80">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link href="/" className="group flex items-baseline gap-3">
          <span className="font-heading text-2xl tracking-tight">Genesis</span>
          <span className="hidden text-sm text-muted-foreground sm:inline">
            Immagini stock, un lotto alla volta
          </span>
        </Link>
        <Link
          href="/"
          className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          Nuovo lotto
        </Link>
      </div>
    </header>
  );
}
