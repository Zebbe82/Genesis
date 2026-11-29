import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { getLabView, startLabRuns, refreshLabCosts } from "../src/lib/culling-lab";
import { createJob, getDb, insertImage } from "../src/lib/db";
import { LAB_PROFILES } from "../src/lib/lab-types";
import { stockBrief } from "../src/lib/themes";
import { GET, POST } from "../src/app/api/lab/[id]/route";

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "genesis-dev-culling-"));
  process.env.LOTTO_DATA_DIR = root;
  process.env.OPENROUTER_API_KEY = "local-test-only";
  process.env.GENESIS_ADMIN_LAB = "1";
  const originalFetch = globalThis.fetch;
  const clean = JSON.stringify({ decision: "keep", defect: "none", reason: "No visible defects." });
  const invalid = "unparseable paid response";
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const studioOrigin = "http://127.0.0.1:4318";
  process.env.GENESIS_STUDIO_ORIGIN = studioOrigin;
  const labPath = "http://localhost:4318/api/lab/sample";
  const context = { params: Promise.resolve({ id: "sample" }) };
  const post = (body: unknown, origin = studioOrigin) => POST(new Request(labPath, {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body),
  }), context);
  let fetchCount = 0;
  let active = 0;
  let maxActive = 0;
  let metadataCalls = 0;
  let mode = "compare";
  const frames = new Map<string, Set<string>>();
  const attempts = new Map<string, number>();
  const jpeg = (red: number) => sharp({ create: { width: 70, height: 50, channels: 3, background: { r: red, g: 10, b: 30 } } }).jpeg().toBuffer();
  async function sample(id: string, count: number) {
    const brief = stockBrief({ themeIt: "Christmas", customPrompt: "", targetCount: count, ratio: "3:2" });
    createJob({ id, targetCount: count, orderText: "Christmas", brief, modelId: "test-model", autoKeyword: false,
      safetyCap: count, simulation: false, plan: [], labSample: true, longSide: 0, cullingMode: "manual" });
    const folder = path.join(root, "jobs", id);
    await fs.mkdir(folder, { recursive: true });
    for (let index = 0; index < count; index++) {
      const file = path.join("jobs", id, index + ".jpg");
      await fs.writeFile(path.join(root, file), await jpeg(20 + index * 20));
      insertImage({ id: id + "-" + index, jobId: id, slotIndex: index + 1, prompt: "Sample", style: "photo",
        requestedRatio: "3:2", generateRatio: "3:2", cropped: false, fileRel: file, verdict: "keep", verdictSource: "generation", reason: "Sample" });
    }
  }
  async function wait(id: string) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const view = getLabView(id);
      if (view.runs.length && view.runs.every(run => run.status !== "running")) return view;
      await delay(15);
    }
    throw new Error("Laboratory run did not settle.");
  }
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/generation?")) {
        metadataCalls++;
        return Response.json({ data: { total_cost: 0.0007 } });
      }
      assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.provider.require_parameters, true);
      const profile = LAB_PROFILES.find(p => p.model === body.model && p.effort === body.reasoning.effort);
      assert.ok(profile, "Each request must use a supported, pinned profile");
      const id = ++fetchCount;
      active++;
      maxActive = Math.max(maxActive, active);
      await delay(8);
      active--;
      const frame = body.messages[1].content[1].image_url.url as string;
      if (!frames.has(profile.id)) frames.set(profile.id, new Set());
      frames.get(profile.id)!.add(frame);
      const key = profile.id + frame;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      let content = clean;
      let model = body.model;
      if (mode === "credits") return Response.json({ error: "insufficient credits" }, { status: 402 });
      if (mode === "doubt") content = JSON.stringify({ decision: "review", reason: "Inspect the handle.", defect: "geometry", focus: null });
      if (mode === "compare") {
        if (profile.id === "carbon-low") content = invalid;
        if (profile.id === "astra-low" && attempt === 1) content = JSON.stringify({ decision: "review", reason: "Inspect the handle.", defect: "geometry", focus: [30, 50, 900, 920] });
        if (profile.id === "neon-medium") model = "unexpected/other-model";
        if (profile.id === "sol-medium") content = JSON.stringify({ decision: "reject", reason: "The mug handle floats above the cup.", defect: "floating" });
      }
      return Response.json({ id: "gen-lab-" + id, model, ...(profile.id === "sol-medium" ? {} : { usage: { cost: 0.001 } }),
        choices: [{ message: { content } }] });
    };
    await sample("sample", 2);
    assert.equal(getLabView("sample").ready, false);
    assert.equal((await post({ profileIds: ["carbon-low"] })).status, 409);
    getDb().prepare("UPDATE jobs SET status='done' WHERE id='sample'").run();
    assert.equal((await post({ profileIds: ["bad"] })).status, 400);
    assert.equal((await post({ profileIds: ["carbon-low"] }, "https://example.com")).status, 403);
    assert.equal((await post({ profileIds: ["carbon-low"] }, "http://localhost:4318")).status, 403);
    assert.equal((await post({ profileIds: ["carbon-low"] }, "null")).status, 403);
    const [first, second] = await Promise.all([post({ profileIds: ["carbon-low", "astra-low"] }), post({ profileIds: LAB_PROFILES.map(p => p.id) })]);
    assert.equal(first.status, 200); assert.equal(second.status, 200);
    const finished = await wait("sample");
    const withCosts = await refreshLabCosts("sample");
    assert.equal(finished.runs.length, 6);
    assert.ok(maxActive > 1 && maxActive <= 6);
    for (const run of withCosts.runs) {
      assert.equal(run.status, "done");
      assert.equal(run.results.length, 2);
      assert.equal(run.costs.complete, true);
      assert.deepEqual(frames.get(run.profileId), frames.get("carbon-low"), "Identical whole frames across profiles");
      const error = run.profileId === "carbon-low" || run.profileId === "neon-medium";
      const detail = run.profileId === "astra-low";
      const sol = run.profileId === "sol-medium";
      assert.ok(run.results.every(r => r.verdict === (error ? "error" : sol ? "reject" : "keep")));
      assert.equal(run.costs.requestCount, error || detail ? 4 : 2);
      assert.equal(run.costs.confirmedUsd, run.costs.requestCount * (sol ? 0.0007 : 0.001));
    }
    assert.equal(metadataCalls, 2);
    const settledCalls = fetchCount;
    await post({ profileIds: LAB_PROFILES.map(p => p.id) });
    await post({ refreshCosts: true });
    assert.equal(fetchCount, settledCalls, "Repeated starts and cost refreshes do not resubmit images");

    await sample("partial", 3);
    const connection = getDb();
    connection.prepare("UPDATE jobs SET status='stopped' WHERE id='partial'").run();
    connection.prepare("UPDATE images SET verdict='pending' WHERE id='partial-1'").run();
    connection.prepare("UPDATE images SET file_rel=NULL, verdict='error' WHERE id='partial-2'").run();
    mode = "credits";
    await startLabRuns("partial", ["carbon-low"]);
    assert.equal((await wait("partial")).runs[0].status, "interrupted");
    mode = "resume";
    await startLabRuns("partial", ["carbon-low"]);
    const resumed = await wait("partial");
    assert.ok(resumed.runs[0].results.every(r => r.verdict === "keep"));
    assert.equal(resumed.images.length, 2);
    assert.ok(!resumed.runs[0].costs.complete, "Missing response identifiers cannot become a verified zero");
    await fs.writeFile(path.join(root, "jobs", "partial", "0.jpg"), await jpeg(250));
    const beforeMutationCheck = fetchCount;
    await startLabRuns("partial", ["astra-medium"]);
    const comparison = await wait("partial");
    const changed = comparison.runs.find(r => r.profileId === "astra-medium")!;
    assert.equal(changed.results[0].verdict, "error");
    assert.match(changed.results[0].reason, /changed/);
    assert.equal(fetchCount, beforeMutationCheck + 1, "Changed file must never reach the provider");
    // Reopen the same real SQLite file in a fresh process, as the portable would after a crash.
    connection.prepare("UPDATE dev_lab_runs SET status='running',finishedAt=NULL WHERE id=?").run(changed.id);
    connection.prepare("UPDATE dev_lab_results SET verdict='working' WHERE run=? AND ordinal=0").run(changed.id);
    connection.prepare("UPDATE dev_lab_results SET verdict='pending' WHERE run=? AND ordinal=1").run(changed.id);
    const restarted = spawnSync(process.execPath, [...process.execArgv, process.argv[1], "--recover-sample"], {
      encoding: "utf8", windowsHide: true, timeout: 15_000,
    });
    assert.equal(restarted.status, 0, restarted.stderr);
    const recovered = getLabView("partial").runs.find(r => r.id === changed.id)!;
    assert.equal(recovered.status, "interrupted");
    assert.deepEqual(recovered.results.map(r => r.verdict), ["error", "pending"]);
    assert.match(recovered.results[0].reason, /interrupted/i);
    const beforeResume = fetchCount;
    await startLabRuns("partial", ["astra-medium"]);
    const rerun = (await wait("partial")).runs.find(r => r.id === changed.id)!;
    assert.deepEqual(rerun.results.map(r => r.verdict), ["error", "keep"]);
    assert.equal(fetchCount, beforeResume + 1, "Resume dispatches only previously unstarted cells");
    mode = "doubt";
    await sample("doubts", 6);
    connection.prepare("UPDATE jobs SET status='done' WHERE id='doubts'").run();
    await startLabRuns("doubts", ["astra-low"]);
    const doubtful = (await wait("doubts")).runs[0];
    assert.equal(doubtful.status, "done", "Inconclusive but valid replies should not interrupt the comparison");
    assert.ok(doubtful.results.every(r => r.verdict === "error"));
    assert.equal(doubtful.costs.requestCount, 12);
    delete process.env.GENESIS_ADMIN_LAB;
    assert.equal((await GET(new Request(labPath), context)).status, 404);
    assert.equal((await post({ profileIds: ["carbon-low"] })).status, 404);
    console.log("Dev culling verified: six pinned profiles, same pixels, real charge attribution, partial batches, concurrency and resume.");
  } finally {
    globalThis.fetch = originalFetch;
    getDb().close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
if (process.argv.includes("--recover-sample")) {
  globalThis.fetch = () => Promise.reject(new Error("Recovery must never resubmit a paid image."));
  getLabView("partial");
  getDb().close();
} else {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
