import Link from "next/link";

export function WorkflowNavigation({ folder = false }: { folder?: boolean }) {
  const link = "rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-primary";
  return <nav aria-label="Workflow" className="inline-flex max-w-full rounded-lg border border-border p-1">
    <Link href="/" aria-current={folder ? undefined : "page"} className={link}>Generate images</Link>
    <Link href="/folder-culling" aria-current={folder ? "page" : undefined} className={link}>Review images in a folder</Link>
  </nav>;
}
