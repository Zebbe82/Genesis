import Link from "next/link";

export function SiteHeader() {
  return (
    <header>
      <div className="mx-auto w-full max-w-md px-4 py-5">
        <Link href="/" className="text-xl font-medium tracking-tight text-foreground">
          Genesis
        </Link>
      </div>
    </header>
  );
}
