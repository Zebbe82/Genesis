import type { ReactNode } from "react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";

export function ConnectionCard({ name, status, actions, children }: {
  name: string;
  status: string;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-col gap-1">
          <CardTitle><h2>{name}</h2></CardTitle>
          <p className="text-xs text-muted-foreground">{status}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </CardHeader>
      {children}
    </Card>
  );
}
