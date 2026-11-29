import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { exiftool } from "exiftool-vendored";
import sharp from "sharp";
import { createPhotoKeyworderAuth, startPhotoKeyworderBroker } from "../desktop/photokeyworder-auth.js";
import { GET, POST } from "../src/app/api/photokeyworder/session/route";
import { POST as saveKeys } from "../src/app/api/secrets/route";
import { GET as downloadCsv } from "../src/app/api/jobs/[id]/csv/route";
import { absoluteImagePath, createJob, getDb, getImageRow, getJobRow, insertImage, listImages, saveImageExportPath, saveImageKeywords, toJobView, updateJob } from "../src/lib/db";
import { DEFAULT_KEYWORDING_OPTIONS } from "../src/lib/keywording-options";
import { keywordImage, photoKeyworderAccount, photoKeyworderKeyRejection } from "../src/lib/photokeyworder";
import { batchProgress, imageStep } from "../src/lib/pipeline";
import { keywordBlocker } from "../src/lib/preflight";
import { batchWorkInProgress, keywordKeptImages, PK_CONCURRENCY, resumeInterruptedJobs } from "../src/lib/runner";
import { clearSecret, loadSecretsIntoEnv, saveSecrets } from "../src/lib/secrets";

const local = "http://127.0.0.1/api/photokeyworder/session";
const imagesApi = "https://api.photokeyworder.ai/v1/images/";
const creditsApi = "https://api.photokeyworder.ai/v1/account/credits.php";
const metadata = (name: string, credits = 50) => Response.json({
  success: true, title: name, description: "Stock photo of a shell.", keywords: ["shell", "beach"], credits_left: credits,
});
const manualLogin = (token: string) => new Request(local, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
});

async function until(condition: () => boolean) {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for keyword delivery");
    await sleep(10);
  }
}

function reopenDatabase() {
  getDb().close();
  delete (globalThis as { __lottoDb?: unknown }).__lottoDb;
}

test("PhotoKeyworder delivery and recovery on disk", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-keyword-recovery-"));
  const env = ["LOTTO_DATA_DIR", "LOTTO_SECRETS_PATH", "GENESIS_PK_SOCKET", "GENESIS_PK_BROKER_SECRET",
    "GENESIS_PK_CONNECTION_ID", "PHOTOKEYWORDER_API_TOKEN", "OPENROUTER_API_KEY"];
  const original = env.map((name) => process.env[name]);
  for (const name of env) delete process.env[name];
  process.env.LOTTO_DATA_DIR = root;
  process.env.LOTTO_SECRETS_PATH = path.join(root, "secrets.json");
  t.after(async () => {
    await exiftool.end();
    reopenDatabase();
    fs.rmSync(root, { recursive: true, force: true });
    env.forEach((name, i) => {
      if (original[i] === undefined) delete process.env[name];
      else process.env[name] = original[i];
    });
  });
  const jpeg = await sharp({ create: { width: 40, height: 32, channels: 3, background: "blue" } }).jpeg().toBuffer();
  function makeBatch(id: string, count: number, destination = id) {
    const output = path.join(root, "out", destination);
    fs.mkdirSync(output, { recursive: true });
    fs.mkdirSync(path.join(root, "jobs", id), { recursive: true });
    createJob({ id, orderText: "Seashells", targetCount: count, modelId: "test", autoKeyword: true, safetyCap: count,
      simulation: false, plan: [], longSide: 0, outputFolder: output, upscaleEnabled: false,
      brief: { themeIt: "Seashells", themeEn: "Seashells", photoCount: count, illustrationCount: 0,
        ratios: [{ ratio: "1:1", count }], frames: false, centralCopyspace: false, noText: true, notes: [] } });
    for (let i = 0; i < count; i++) {
      const fileRel = path.join("jobs", id, id + "-" + i + ".jpg");
      fs.writeFileSync(absoluteImagePath(fileRel), jpeg);
      insertImage({ id: id + "-" + i, jobId: id, slotIndex: i, fileRel, prompt: "Seashells", style: "photo",
        requestedRatio: "1:1", generateRatio: "1:1", cropped: false, verdict: "keep", verdictSource: "qa", reason: "No problem found." });
    }
    updateJob(id, { status: "done", pipelineStage: "done" });
    return output;
  }

  await t.test("two deliveries share a CSV, survive a locked CSV and download the actual JPEG names", async (t) => {
    const a = "csv-first", b = "csv-second";
    const folder = makeBatch(a, 1, "shared");
    makeBatch(b, 1, "shared");
    for (const id of [a, b]) saveImageKeywords(id + "-0", { title: "Same shell", description: id, keywords: ["shell"] });
    await keywordKeptImages(a);
    const file = path.join(folder, "genesis-keywords.csv");
    const original = fs.readFileSync(file, "utf8");
    const rename = fs.renameSync;
    const lock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
      if (to === file) throw new Error("CSV is open in another application");
      rename(from, to);
    });
    await keywordKeptImages(b);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.match(getJobRow(b)?.keyword_error ?? "", /CSV/);
    const exported = getImageRow(b + "-0")!.export_path!;
    const savedTime = fs.statSync(exported).mtimeMs;
    lock.mock.restore();
    await keywordKeptImages(b);
    assert.equal(getJobRow(b)?.keyword_error, null);
    assert.equal(fs.statSync(exported).mtimeMs, savedTime);
    const csv = fs.readFileSync(file, "utf8");
    const names = [a,b].map(id => path.basename(getImageRow(id + "-0")!.export_path!));
    assert.notEqual(names[0], names[1]);
    for (const name of names) assert.ok(csv.includes(name + ","), name);
    const response = await downloadCsv(new Request(local), { params: Promise.resolve({ id: b }) });
    assert.ok((await response.text()).includes(names[1] + ","));
  });

  await t.test("startup recovers the delivery of a stopped batch before its first keyword worker", async () => {
    const id = "stopped-at-keyword";
    makeBatch(id, 1);
    saveImageKeywords(id + "-0", { title: "Saved shell", description: "Shell", keywords: ["shell"] });
    updateJob(id, { status: "stopped", pipelineStage: "keyword", keywordStatus: "off" });
    resumeInterruptedJobs();
    assert.ok(batchWorkInProgress(id));
    await until(() => !batchWorkInProgress(id));
    assert.equal(getJobRow(id)?.status, "stopped");
    assert.equal(getJobRow(id)?.pipeline_stage, "done");
    assert.ok(getImageRow(id + "-0")?.export_path);
  });

  await t.test("a failed JPEG write survives restart and needs one paid response in total", async (t) => {
    const id = "locked";
    const imageId = id + "-0";
    const output = makeBatch(id, 1);
    saveSecrets({ photokeyworder: "pk-local-write" });
    let uploads = 0;
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      assert.equal(url, imagesApi);
      assert.equal((init.body as FormData).get("filename"), imageId + ".jpg");
      uploads++;
      return metadata("Seashell");
    });
    const locked = t.mock.method(exiftool, "write", async () => { throw new Error("File is in use"); });
    await keywordKeptImages(id);
    assert.equal(uploads, 1);
    assert.equal(getJobRow(id)?.keyword_status, "failed");
    assert.match(batchProgress(toJobView(getJobRow(id)!), output).stepTitle, /incomplete/i);
    assert.equal(listImages(id)[0].metadataWritePending, true);
    assert.equal(getImageRow(imageId)?.title, null);
    assert.equal(getImageRow(imageId)?.export_path, null);
    assert.ok(!fs.readdirSync(output).some((file) => file.endsWith(".jpg")));
    const csv = path.join(output, "genesis-keywords.csv");
    assert.ok(!fs.existsSync(csv) || !fs.readFileSync(csv, "utf8").includes("Seashell"));

    locked.mock.restore();
    clearSecret("photokeyworder");
    reopenDatabase();
    // Simulate exit while a delivery was active. Startup must only finish the JPEG.
    updateJob(id, { status: "running", pipelineStage: "keyword", keywordStatus: "running" });
    resumeInterruptedJobs();
    await until(() => !batchWorkInProgress(id) && getJobRow(id)?.keyword_status === "done");
    assert.equal(getJobRow(id)?.status, "done");
    assert.equal(getJobRow(id)?.attempt_count, 1);
    assert.equal(getImageRow(imageId)?.pending_keyword_json, null);
    assert.equal(getImageRow(imageId)?.title, "Seashell");
    const final = getImageRow(imageId)?.export_path;
    assert.ok(final);
    assert.equal((await exiftool.read(final)).Title, "Seashell");
    assert.match(fs.readFileSync(csv, "utf8"), /Seashell/);
    await keywordKeptImages(id);
    assert.equal(uploads, 1);
  });

  await t.test("desktop reconnect with ten in flight finishes 4 old successes and sends only the other 20 of 24", async (t) => {
    const id = "shell";
    const output = makeBatch(id, 24);
    makeBatch("untouched", 1);
    const pk = "pk-reused-by-provider";
    saveSecrets({ photokeyworder: pk, openrouter: "or-recovery-test" });
    let paired = false;
    const auth = createPhotoKeyworderAuth({
      userData: root, removeLegacy: undefined,
      safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "mock",
        encryptString: (key: string) => Buffer.from(key), decryptString: (value: Buffer) => value.toString() },
      openExternal: async () => {}, wait: async () => {},
      request: async (url) => new URL(String(url)).pathname.endsWith("poll.php")
        ? Response.json(paired ? { status: "completed", user_id: 123, api_key: pk } : { status: "expired" })
        : Response.json({ success: true, credits_left: 100 }),
    });
    auth.migrate();
    const broker = await startPhotoKeyworderBroker(auth.getSession, root);
    process.env.GENESIS_PK_SOCKET = broker.socket;
    process.env.GENESIS_PK_BROKER_SECRET = broker.secret;
    t.after(() => {
      broker.close();
      delete process.env.GENESIS_PK_SOCKET;
      delete process.env.GENESIS_PK_BROKER_SECRET;
    });
    const notify = () => POST(new Request(local, { method: "POST", headers: { Authorization: "Bearer " + broker.secret } }));
    const inFlight = new Map<string, (response: Response) => void>();
    const newUploads: string[] = [];
    const unexpected: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url !== imagesApi) {
        unexpected.push(url);
        throw new Error("Unexpected request");
      }
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + pk);
      const name = String((init.body as FormData).get("filename"));
      if (!paired) {
        assert.ok(!inFlight.has(name));
        return new Promise<Response>((resolve) => inFlight.set(name, resolve));
      }
      newUploads.push(name);
      return metadata(name);
    });
    const previous = keywordKeptImages(id);
    await until(() => inFlight.size === PK_CONCURRENCY);
    const wave = Array.from(inFlight);
    wave[0][1](new Response(null, { status: 401 }));
    await until(() => getJobRow(id)?.keyword_status === "awaiting_connection");
    const oldSuccesses = wave.slice(1, 5);
    oldSuccesses[0][1](metadata(oldSuccesses[0][0]));
    await until(() => listImages(id).some((image) => image.title !== null));
    const view = toJobView(getJobRow(id)!);
    assert.equal(batchProgress(view, output).stepTitle, "Keywording paused");
    assert.match(imageStep(view.images.find((image) => !image.title)!, view)!, /reconnection/);
    assert.equal((await photoKeyworderAccount()).state, "revoked");
    assert.ok((await auth.login()).error);
    assert.equal((await notify()).status, 200);
    assert.equal((await POST(new Request(local, { method: "POST" }))).status, 405);
    assert.equal(getJobRow(id)?.keyword_status, "awaiting_connection");
    assert.equal(inFlight.size, PK_CONCURRENCY);

    paired = true;
    assert.deepEqual(await auth.login(), { connected: true });
    assert.equal((await notify()).status, 200);
    assert.equal((await notify()).status, 200);
    assert.equal(newUploads.length, 0, "Wait for previously dispatched requests");
    for (const [name, reply] of oldSuccesses.slice(1)) reply(metadata(name));
    for (const [, reply] of wave.slice(5)) reply(new Response(null, { status: 403 }));
    await previous;
    await until(() => !batchWorkInProgress(id));
    assert.equal(getJobRow(id)?.keyword_status, "done");
    assert.equal(getJobRow(id)?.attempt_count, 24);
    assert.deepEqual(newUploads.slice().sort(), listImages(id).map((image) => image.id + ".jpg")
      .filter((name) => !oldSuccesses.some(([done]) => name === done)).sort());
    assert.equal(newUploads.length, 20);
    assert.equal(fs.readdirSync(output).filter((file) => file.endsWith(".jpg")).length, 24);
    assert.equal(getJobRow("untouched")?.keyword_status, "off");
    assert.deepEqual(unexpected, []);
    assert.equal((await notify()).status, 200);
    assert.equal(newUploads.length, 20);
  });

  await t.test("manual reconnection after restart resumes only a waiting delivery", async (t) => {
    const id = "manual-link";
    makeBatch(id, 12);
    const legacy = "legacy-partial";
    const legacyFolder = makeBatch(legacy, 2);
    const delivered = path.join(legacyFolder, "previously-exported.jpg");
    fs.writeFileSync(delivered, jpeg);
    const originalStat = fs.statSync(delivered);
    saveImageKeywords(legacy + "-0", { title: "Previous export", description: "Seashell", keywords: ["shell"] });
    saveImageExportPath(legacy + "-0", delivered);
    updateJob(legacy, { keywordStatus: "partial", keywordError: "Your PhotoKeyworder connection was revoked. Connect your account again." });
    makeBatch("unrelated-failure", 1);
    updateJob("unrelated-failure", { keywordStatus: "failed", keywordError: "Disk full" });
    saveSecrets({ photokeyworder: "pk-old-link" });
    const names: string[] = [];
    let refused = 0;
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      assert.equal(url, imagesApi);
      const token = new Headers(init.headers).get("authorization");
      const name = (init.body as FormData).get("filename");
      if (token !== "Bearer pk-new-link") {
        if (name) refused++;
        return new Response(null, { status: 403 });
      }
      if (!name) return new Response(null, { status: 422 });
      names.push(String(name));
      return metadata(String(name));
    });
    await keywordKeptImages(id);
    assert.ok(refused > 0 && refused <= PK_CONCURRENCY);
    assert.equal(getJobRow(id)?.keyword_status, "awaiting_connection");
    const oldCount = refused;
    reopenDatabase();
    loadSecretsIntoEnv();
    resumeInterruptedJobs();
    assert.equal((await POST(manualLogin("wrong"))).status, 401);
    assert.equal((await saveKeys(new Request(local, { method: "POST", body: JSON.stringify({ photokeyworder: "wrong" }) }))).status, 401);
    assert.equal(process.env.PHOTOKEYWORDER_API_TOKEN, "pk-old-link");
    await keywordKeptImages(id);
    assert.equal(refused, oldCount);
    assert.equal(getJobRow(legacy)?.keyword_status, "partial");
    assert.equal((await POST(manualLogin("pk-new-link"))).status, 200);
    await until(() => !batchWorkInProgress(id) && !batchWorkInProgress(legacy));
    const expected = [...Array.from({ length: 12 }, (_, i) => id + "-" + i + ".jpg"), legacy + "-1.jpg"];
    assert.deepEqual(names.sort(), expected.sort());
    assert.equal(fs.statSync(delivered).mtimeMs, originalStat.mtimeMs);
    assert.equal(listImages(legacy)[0].agencyReady, true);
    assert.equal(getJobRow(legacy)?.keyword_status, "done");
    assert.equal(getJobRow("unrelated-failure")?.keyword_status, "failed");
    assert.equal(getJobRow(id)?.keyword_status, "done");
    assert.equal(getJobRow("untouched")?.keyword_status, "off");
  });

  await t.test("manual credits refresh after a top-up, distinguish unknown balance from zero and a revoked key", async (t) => {
    saveSecrets({ photokeyworder: "pk-manual-balance" });
    let balance = 0;
    let status = 200;
    let validKey = true;
    let lookups = 0;
    let uploads = 0;
    let probes = 0;
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url === creditsApi) {
        lookups++;
        return Response.json({ success: status === 200, credits_left: balance }, { status });
      }
      assert.equal(url, imagesApi);
      if (!(init.body as FormData).has("data")) {
        probes++;
        return new Response(null, { status: validKey ? 422 : 401 });
      }
      uploads++;
      return metadata("Sample", 0);
    });
    await keywordImage({ jpeg, filename: "sample.jpg", options: DEFAULT_KEYWORDING_OPTIONS });
    assert.match(await keywordBlocker(5) ?? "", /0 credits/);
    balance = 50;
    assert.equal(await keywordBlocker(5), null);
    const account = await (await GET(new Request(local + "?balance=1"))).json();
    assert.equal(account.credits, 50);
    assert.equal(lookups, 3);
    status = 503;
    assert.equal(await keywordBlocker(5), null);
    const offline = await photoKeyworderAccount();
    assert.equal(offline.credits, null);
    assert.equal(offline.lastKnown?.credits, 50);
    assert.ok(offline.lastKnown?.checkedAt);
    status = 403;
    assert.equal(await keywordBlocker(5), null);
    assert.equal(await photoKeyworderKeyRejection(), null);
    assert.equal(probes, 1);
    validKey = false;
    assert.match(await keywordBlocker(5) ?? "", /Connect your PhotoKeyworder account again/);
    assert.equal((await photoKeyworderAccount()).state, "revoked");
    assert.equal(uploads, 1);
  });
});
