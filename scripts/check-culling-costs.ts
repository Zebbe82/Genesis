import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { readOpenRouterAccounting } from "../src/lib/openrouter-accounting";
import { accountingObserver, qaCostSummary, reconcileQaCosts } from "../src/lib/qa-costs";
import { reviewImage, QualityCheckError } from "../src/lib/qa";
import { CULL_JUDGES } from "../src/lib/models";
import { stockBrief } from "../src/lib/themes";
import { getDb } from "../src/lib/db";
import { chatText } from "../src/lib/openrouter";

async function main() {
  process.env.LOTTO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-costs-028-"));
  process.env.OPENROUTER_API_KEY = "invalid-test-key";
  const previousFetch = globalThis.fetch;
  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "red" } }).jpeg().toBuffer();
  const clean = JSON.stringify({ decision: "keep", defect: "none", reason: "No visible defects." });
  const models: string[] = [];
  let metadata = 0;
  let metadataAvailable = true;
  let phase = "recover";
  let call = 0;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/generation?")) {
        assert.equal(init?.method, "GET"); metadata++;
        return metadataAvailable ? Response.json({ data: { total_cost: 0.005 } }) : new Response(null, { status: 404 });
      }
      const body = JSON.parse(String(init?.body));
      models.push(body.model); call++;
      if (phase === "lost") throw new TypeError("Connection lost after dispatch");
      if (phase === "interrupted-body") {
        return new Response(new ReadableStream({ start(controller) { controller.error(new DOMException("Body read timed out", "TimeoutError")); } }), {
          headers: { "X-Generation-Id": "gen-header-recovered" },
        });
      }
      const envelope = { id: `${phase}-${call}`, model: body.model };
      if (body.model === CULL_JUDGES.carbon.model) return Response.json({ ...envelope, usage: { cost: 0.002 }, choices: [{ message: { content: "invalid JSON" } }] });
      return Response.json({ ...envelope, choices: [{ message: { content: clean } }] });
    };
    const result = await reviewImage(jpeg, stockBrief({ themeIt: "Christmas", customPrompt: "", targetCount: 1, ratio: "3:2" }), undefined, undefined, undefined, undefined, accountingObserver("batch", "recover", "image"));
    assert.equal(result.verdict, "keep"); assert.equal(result.judgeModel, CULL_JUDGES.astra.model);
    assert.deepEqual(models, [CULL_JUDGES.carbon.model, CULL_JUDGES.carbon.model, CULL_JUDGES.astra.model]);
    assert.equal(qaCostSummary("batch", "recover").confirmedUsd, 0.004);
    assert.equal(qaCostSummary("batch", "recover").complete, false);
    const settled = await reconcileQaCosts("batch", "recover");
    assert.equal(settled.confirmedUsd, 0.009, "Charged invalid Carbon output and Astra backup must both count");
    assert.equal(settled.complete, true); assert.equal(metadata, 1); assert.equal(call, 3);
    await reconcileQaCosts("batch", "recover"); assert.equal(metadata, 1);
    phase = "lost";
    await assert.rejects(reviewImage(jpeg, stockBrief({ themeIt: "Christmas", customPrompt: "", targetCount: 1, ratio: "3:2" }), undefined, undefined, undefined, undefined, accountingObserver("batch", "lost", "image")), QualityCheckError);
    const lost = await reconcileQaCosts("batch", "lost");
    assert.equal(lost.complete, false); assert.equal(lost.missingGenerationIds, 3);
    assert.equal(lost.billingState, "unavailable"); assert.equal(lost.canRetry, false);
    assert.equal(metadata, 1, "Missing response IDs must remain unknown, never retried for billing");
    assert.equal(readOpenRouterAccounting({ usage: { cost: 0 } }).costUsd, 0);
    assert.equal(readOpenRouterAccounting({ usage: { cost_details: { upstream_inference_cost: 99 } } }).costUsd, null);
    const observer = accountingObserver("batch", "dedup", "image");
    for (const callId of ["a", "b"]) {
      const base = { callId, model: CULL_JUDGES.carbon.model, startedAt: new Date().toISOString() };
      observer({ ...base, phase: "started" });
      observer({ ...base, phase: "settled", generationId: "one-charge", costUsd: 0.25 });
    }
    assert.equal(qaCostSummary("batch", "dedup").confirmedUsd, 0.25);
    const delayedObserver = accountingObserver("batch", "delayed", "image");
    const delayedCall = { callId: "delayed", model: CULL_JUDGES.carbon.model, startedAt: new Date().toISOString() };
    delayedObserver({ ...delayedCall, phase: "started" });
    delayedObserver({ ...delayedCall, phase: "settled", generationId: "delayed-charge" });
    metadataAvailable = false;
    assert.equal(qaCostSummary("batch", "delayed").billingState, "updating");
    for (let i = 0; i < 3; i++) {
      getDb().prepare("UPDATE qa_calls SET checked_at=NULL WHERE owner_id=?").run("delayed");
      await Promise.all([reconcileQaCosts("batch", "delayed"), reconcileQaCosts("batch", "delayed")]);
    }
    assert.equal(metadata, 4, "Concurrent retries must request metadata only once per attempt");
    assert.equal(qaCostSummary("batch", "delayed").billingState, "unavailable");
    assert.equal(qaCostSummary("batch", "delayed").canRetry, true);
    metadataAvailable = true;
    assert.equal((await reconcileQaCosts("batch", "delayed")).billingState, "unavailable");
    const retried = await reconcileQaCosts("batch", "delayed", true);
    assert.equal(retried.billingState, "verified");
    assert.equal(retried.confirmedUsd, 0.005);

    const partialObserver = accountingObserver("batch", "partial", "image");
    for (const [callId, costUsd] of [["charged", 0.026298], ["timed-out", null], ["http-504", null]] as const) {
      const base = { callId, model: CULL_JUDGES.carbon.model, startedAt: new Date().toISOString() };
      partialObserver({ ...base, phase: "started" });
      partialObserver({ ...base, phase: "settled", costUsd });
    }
    const partial = await reconcileQaCosts("batch", "partial");
    assert.equal(partial.billingState, "partial");
    assert.equal(partial.confirmedUsd, 0.026298);
    assert.equal(partial.complete, false);
    assert.equal(partial.unresolvedRequests, 2);
    assert.equal(partial.canRetry, false, "Absent IDs are not candidates for repeated lookups");

    phase = "interrupted-body";
    const chargedRequests = call;
    await assert.rejects(chatText({ system: "Inspect", user: "Image", onAccounting: accountingObserver("batch", "interrupted-body", "image") }), { name: "TimeoutError" });
    const interrupted = qaCostSummary("batch", "interrupted-body");
    assert.equal(interrupted.missingGenerationIds, 0);
    assert.equal(interrupted.billingState, "updating");
    const recovered = await reconcileQaCosts("batch", "interrupted-body");
    assert.equal(recovered.confirmedUsd, 0.005);
    assert.equal(recovered.billingState, "verified");
    assert.equal(call, chargedRequests + 1, "Accounting recovery must not rerun culling");
    console.log("Culling cost checks passed: Carbon/Astra, charged failures, API reconciliation, unknown charges and deduplication.");
  } finally { globalThis.fetch = previousFetch; }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
