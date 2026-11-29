import { getJobRow, isCreditPaused, toJobView } from "@/lib/db";
import { labEnabled } from "@/lib/lab-enabled";
import { batchWorkInProgress, kickJob } from "@/lib/runner";
import { qaCostSummary, reconcileQaCosts } from "@/lib/qa-costs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const row = getJobRow(id);
  if (!row || Boolean(row.lab_sample) !== labEnabled()) return Response.json({ error: "Batch not found." }, { status: 404 });
  if (row.status === "running") kickJob(id);
  const refreshCosts = new URL(request.url).searchParams.get("refreshCosts") === "1";
  const costs = row.lab_sample ? null : refreshCosts ? await reconcileQaCosts("batch", id, true) : qaCostSummary("batch", id);
  const cullingActive = row.status === "running" && row.pipeline_stage === "generate";
  if (!refreshCosts && !cullingActive && !isCreditPaused(row) && costs?.billingState === "updating") {
    // Metadata only, throttled in the ledger. Polling remains responsive.
    void reconcileQaCosts("batch", id).catch(() => undefined);
  }
  const view = toJobView(row);
  return Response.json({ ...view, finishingStop: view.status === "stopped" && batchWorkInProgress(id), ...(costs?.requestCount ? { qualityCosts: costs } : {}) });
}
