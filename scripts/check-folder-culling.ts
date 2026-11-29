import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { decideFolderItem, controlFolder, folderHistory, folderView, scanFolder } from "../src/lib/folder-culling";
import { fileDigest } from "../src/lib/folder-files";
import { createJob, getDb, insertImage, saveImageAgency } from "../src/lib/db";
import { parseOrderLocally } from "../src/lib/brief";
import { qaCostSummary } from "../src/lib/qa-costs";
import { POST } from "../src/app/api/folder-culling/route";

async function main() {
  if (process.platform !== "win32") { console.log("Windows folder integration tests skipped on this platform."); return; }
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "genesis-folder-test-"));
  process.env.LOTTO_DATA_DIR = path.join(sandbox, "profile");
  process.env.OPENROUTER_API_KEY = "folder-test-key";
  const root = path.join(sandbox, "stock");
  await fs.mkdir(root);
  const jpeg = (width: number) => sharp({ create: { width, height: 60, channels: 3, background: "red" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const good = await jpeg(100), bad = await jpeg(110), doubt = await jpeg(120);
  for (let i = 0; i < 496; i++) await fs.writeFile(path.join(root, i + ".jpg"), good);
  await fs.writeFile(path.join(root, "broken.png"), "invalid");
  await fs.writeFile(path.join(root, "bad.jpg"), bad);
  await fs.writeFile(path.join(root, "uncertain.jpg"), doubt);
  await fs.writeFile(path.join(root, "replace.jpg"), await jpeg(130));
  await fs.writeFile(path.join(root, "ignore.txt"), "ignore");
  await fs.mkdir(path.join(root, "subdir"));
  await fs.writeFile(path.join(root, "subdir", "ignored.jpg"), bad);
  let calls = 0, active = 0, peak = 0, trashCalls = 0;
  let doubtful = true, credit = false, outage = false;
  const models: string[] = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).endsWith("/recycle-cull-file")) {
      trashCalls++;
      return Response.json({ recycled: false });
    }
    assert.ok(String(url).endsWith("/chat/completions"), "No generator or keywording call is allowed");
    const body = JSON.parse(String(init?.body));
    const index = ++calls;
    models.push(body.model);
    peak = Math.max(peak, ++active);
    try {
      const bytes = Buffer.from(body.messages[1].content[1].image_url.url.split(",")[1], "base64");
      const image = await sharp(bytes).metadata();
      assert.equal(image.width, 60, "Apply EXIF rotation before judging");
      assert.equal(image.exif, undefined);
      assert.doesNotMatch(body.messages[0].content, /Requested style is photo/);
      if (credit) return new Response("insufficient credits", { status: 402 });
      if (outage) return new Response("temporarily unavailable", { status: 503 });
      if (image.height && [141, 142, 143].includes(image.height)) {
        const images = body.messages[1].content.filter((part: { type: string }) => part.type === "image_url");
        const detail = images.length === 2;
        if (detail) {
          const crop = await sharp(Buffer.from(images[1].image_url.url.split(",")[1], "base64")).metadata();
          assert.ok(crop.width! < image.width! && crop.height! < image.height!);
        }
        const decision = detail ? image.height === 141 ? "keep" : image.height === 142 ? "review" : "reject" : "reject";
        const defect = image.height === 141 ? "integrity" : image.height === 142 ? "geometry" : "text";
        const reason = decision === "keep" ? "The object is an edge-on tablet." :
          decision === "review" ? "The lower tube ends behind the jacket." :
          defect === "text" ? "The label has visibly fused letters." : "The object has a malformed shape.";
        return Response.json({ id: "test-" + index, usage: { cost: 0.002 }, choices: [{
          message: { content: JSON.stringify({ decision, defect: decision === "keep" ? "none" : defect, reason,
            focus: [250, 250, 750, 750], text_evidence: detail && defect === "text" ? "deformed_letters" : undefined }) },
        }] });
      }
      const rejected = image.height === 110 || image.height === 111 || image.height === 130;
      if (image.height === 130) await fs.writeFile(path.join(root, "replace.jpg"), good);
      const uncertain = doubtful && [120,125,126].includes(image.height ?? 0);
      const decision = uncertain ? "review" : rejected ? "reject" : "keep";
      const text = JSON.stringify({ decision, defect: decision === "keep" ? "none" : uncertain ? "geometry" : "artifacts",
        reason: uncertain ? "Possible shape error." : rejected ? "Two fork heads merge into one handle." : "No problem found." });
      return Response.json({ id: "test-" + index, usage: { cost: 0.002 }, choices: [{ message: { content: text } }] });
    } finally { active--; }
  };
  const settle = async (id: string) => {
    for (let i = 0; i < 2500; i++) {
      if (!folderView(id).busy) return folderView(id);
      await new Promise(resolve => setTimeout(resolve, 12));
    }
    throw new Error("Folder worker did not finish");
  };
  try {
    assert.equal((await POST(new Request("http://localhost/api/folder-culling", { method: "POST" }))).status, 403);
    const conn = getDb();
    conn.exec(`CREATE TABLE folder_runs(id TEXT PRIMARY KEY, root TEXT NOT NULL, root_identity TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready', mode TEXT NOT NULL DEFAULT 'recycle', message TEXT NOT NULL DEFAULT '');
      INSERT INTO folder_runs(id,root,root_identity,status) VALUES('old','old','1','done'),('undated','undated','2','done')`);
    qaCostSummary("folder", "old");
    const firstCheck = "2026-11-18T12:34:56.000Z";
    conn.prepare("INSERT INTO qa_calls(id,owner_type,owner_id,image_id,model,started_at) VALUES('fixture','folder','old','i','test',?)").run(firstCheck);
    const legacyHistory = folderHistory();
    assert.equal(legacyHistory.find(row => row.id === "old")?.createdAt, firstCheck);
    assert.equal(legacyHistory.find(row => row.id === "undated")?.createdAt, null);
    conn.exec("DELETE FROM folder_runs WHERE id IN ('old','undated')");
    const scan = await scanFolder(root);
    assert.equal(folderHistory()[0].imageCount, 500);
    assert.ok(Date.parse(folderHistory()[0].createdAt!));
    assert.equal(scan.counts.total, 500);
    assert.equal(scan.items.length, 24);
    assert.equal((await scanFolder(root)).id, scan.id);
    assert.equal(calls, 0);
    controlFolder(scan.id, "start", "folder");
    const done = await settle(scan.id);
    assert.deepEqual({ ...done.counts }, { total:500, kept:496, rejected:1, unjudged:3, moved:1, blocked:0, pending:0, skipped:0, pendingUnique:0 });
    assert.equal(scan.counts.pendingUnique, 5, "496 identical photos count as one estimated check");
    assert.ok(calls < 10, "Copies share their paid inspection");
    assert.equal(done.status, "done");
    assert.equal(fileDigest(await fs.readFile(path.join(root, "replace.jpg"))), fileDigest(good));
    assert.equal(fileDigest(await fs.readFile(path.join(root, "_Rejected", scan.id, "bad.jpg"))), fileDigest(bad));
    assert.equal(fileDigest(await fs.readFile(path.join(root,"0.jpg"))), fileDigest(good));
    assert.equal(fileDigest(await fs.readFile(path.join(root,"subdir","ignored.jpg"))), fileDigest(bad));
    assert.ok(peak > 1 && peak <= 4);
    assert.equal(done.cost.confirmedUsd, calls * 0.002);
    let before = calls;
    doubtful = false;
    controlFolder(scan.id, "retry");
    assert.equal((await settle(scan.id)).counts.kept, 497);
    assert.equal(calls - before, 1, "Already judged, unreadable and replaced images never reach the judge again");

    const small = path.join(sandbox, "credit-and-move");
    await fs.mkdir(small);
    const secondBad = await jpeg(111);
    await fs.writeFile(path.join(small, "bad.jpg"), secondBad);
    const second = await scanFolder(small);
    process.env.LOTTO_MJ_BRIDGE = "http://local-test";
    process.env.LOTTO_MJ_BRIDGE_TOKEN = "test";
    controlFolder(second.id, "start", "recycle");
    controlFolder(second.id, "pause");
    assert.equal((await settle(second.id)).counts.pending, 1);
    credit = true;
    controlFolder(second.id, "resume");
    assert.equal((await settle(second.id)).counts.pending, 1);
    assert.equal(trashCalls, 0);
    credit = false;
    controlFolder(second.id, "resume");
    const blocked = await settle(second.id);
    assert.equal(blocked.status, "paused");
    assert.equal(blocked.counts.blocked, 1);
    assert.equal(fileDigest(await fs.readFile(path.join(small,"bad.jpg"))), fileDigest(secondBad));
    before = calls;
    controlFolder(second.id, "resume", "folder");
    assert.equal((await settle(second.id)).counts.moved, 1);
    assert.equal(calls, before);
    assert.equal(trashCalls, 1);

    const thirdRoot = path.join(sandbox, "outage");
    await fs.mkdir(thirdRoot);
    for (let i = 0; i < 20; i++) await fs.writeFile(path.join(thirdRoot, i + ".jpg"), await jpeg(200+i));
    const third = await scanFolder(thirdRoot);
    outage = true;
    controlFolder(third.id, "start");
    const paused = await settle(third.id);
    assert.equal(paused.status, "paused");
    assert.ok(paused.counts.pending >= 14);
    outage = false;
    controlFolder(third.id, "retry");
    const recovered = await settle(third.id);
    assert.equal(recovered.counts.pending, paused.counts.pending);
    assert.equal(recovered.status, "paused");
    // A newly launched process sees the persisted manifest and requires an explicit resume.
    getDb().prepare("UPDATE folder_runs SET status='running' WHERE id=?").run(third.id);
    assert.equal(folderView(third.id).status, "paused");
    controlFolder(third.id, "resume");
    assert.equal((await settle(third.id)).counts.kept, 20);
    assert.equal(folderHistory().length, 3);
    assert.ok(models.includes("openai/gpt-6.2-astra"));

    const manualRoot = path.join(sandbox, "manual");
    await fs.mkdir(manualRoot);
    const manualGood = await jpeg(125), manualBad = await jpeg(126);
    await fs.writeFile(path.join(manualRoot, "keep.jpg"), manualGood);
    await fs.writeFile(path.join(manualRoot, "reject.jpg"), manualBad);
    doubtful = true;
    const manual = await scanFolder(manualRoot);
    controlFolder(manual.id, "start", "folder");
    const undecided = await settle(manual.id);
    assert.equal(undecided.counts.unjudged, 2);
    before = calls;
    await decideFolderItem(manual.id, undecided.items[0].id, "keep");
    await decideFolderItem(manual.id, undecided.items[1].id, "reject");
    const checked = await settle(manual.id);
    assert.equal(checked.counts.kept, 1);
    assert.equal(checked.counts.moved, 1);
    assert.equal(calls, before);
    assert.equal(fileDigest(await fs.readFile(path.join(manualRoot, "keep.jpg"))), fileDigest(manualGood));

    // A restored reject and a renamed keep must both stay in place, even without credits.
    await fs.rename(path.join(manualRoot, "keep.jpg"), path.join(manualRoot, "renamed.jpg"));
    await fs.copyFile(path.join(manualRoot, "_Rejected", manual.id, "reject.jpg"), path.join(manualRoot, "restored.jpg"));
    delete process.env.OPENROUTER_API_KEY;
    const allKnown = await scanFolder(manualRoot);
    process.env.OPENROUTER_API_KEY = "folder-test-key";
    assert.equal(allKnown.status, "done");
    assert.equal(allKnown.counts.skipped, 2);
    assert.equal(allKnown.cost.requestCount, 0);
    assert.equal(calls, before);
    assert.deepEqual(await fs.readFile(path.join(manualRoot, "restored.jpg")), manualBad);

    // Import legacy Genesis native and exported JPEGs only when their private bytes match.
    const jobId = "previous-generated";
    createJob({ id: jobId, orderText: "a cup", targetCount: 2, brief: parseOrderLocally("a cup", 2),
      modelId: "test", autoKeyword: false, safetyCap: 4, simulation: false, plan: [], longSide: 1200 });
    const profile = process.env.LOTTO_DATA_DIR!;
    const native = await jpeg(135), exported = await jpeg(136), neverJudged = await jpeg(137);
    for (const [name, bytes] of [["native", native], ["exported", exported], ["manual", neverJudged]] as const) {
      await fs.writeFile(path.join(profile, name + ".jpg"), bytes);
      await fs.writeFile(path.join(manualRoot, name + "-copy.jpg"), bytes);
    }
    for (const name of ["native","manual"]) insertImage({ id:name, jobId, slotIndex:0, prompt:"cup",
      style:"photo", requestedRatio:"3:2", generateRatio:"3:2", cropped:false, fileRel:name+".jpg",
      verdict:"keep", verdictSource:name === "manual" ? "generation" : "qa", reason:name === "manual" ? "Manual review" : "No problem found." });
    saveImageAgency("native", "exported.jpg");
    await fs.writeFile(path.join(manualRoot, "renamed.jpg"), await jpeg(138));
    const mixed = await scanFolder(manualRoot);
    assert.equal(mixed.counts.skipped, 3);
    assert.equal(mixed.counts.pending, 2, "Changed bytes and an automatically kept manual batch still require inspection");
    controlFolder(mixed.id, "start", "folder");
    assert.equal((await settle(mixed.id)).counts.kept, 2);
    assert.equal(calls - before, 2);

    const oldRoot = path.join(sandbox, "older-manifest");
    await fs.mkdir(oldRoot);
    const oldExport = await jpeg(140);
    await fs.writeFile(path.join(oldRoot, "renamed-export.jpg"), oldExport);
    const old = await scanFolder(oldRoot);
    await fs.writeFile(path.join(profile, "final.jpg"), oldExport);
    saveImageAgency("native", "final.jpg");
    getDb().prepare("UPDATE folder_items SET digest='' WHERE run=?").run(old.id);
    getDb().prepare("UPDATE folder_runs SET status='paused' WHERE id=?").run(old.id);
    before = calls;
    controlFolder(old.id, "resume");
    assert.equal((await settle(old.id)).counts.skipped, 1);
    assert.equal(calls, before, "Resuming an older manifest also recognizes previous generation exports");

    const overlap = await jpeg(145);
    const overlappingRoots = [path.join(sandbox,"duplicate-a"), path.join(sandbox,"duplicate-b")];
    const overlapping = await Promise.all(overlappingRoots.map(async dir => {
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, "same.jpg"), overlap);
      return scanFolder(dir);
    }));
    before = calls;
    overlapping.forEach(view => controlFolder(view.id, "start", "folder"));
    const parallel = await Promise.all(overlapping.map(view => settle(view.id)));
    assert.equal(calls - before, 1);
    assert.equal(parallel.reduce((sum, run) => sum + run.cost.requestCount, 0), 1);
    assert.equal(parallel.reduce((sum, run) => sum + run.counts.skipped, 0), 1);

    const detailRoot = path.join(sandbox, "detail-check");
    await fs.mkdir(detailRoot);
    await fs.writeFile(path.join(detailRoot, "tablet.jpg"), await jpeg(141));
    await fs.writeFile(path.join(detailRoot, "stethoscope.jpg"), await jpeg(142));
    await fs.writeFile(path.join(detailRoot, "label.jpg"), await jpeg(143));
    const detail = await scanFolder(detailRoot);
    before = calls;
    controlFolder(detail.id, "start", "folder");
    const detailResult = await settle(detail.id);
    assert.equal(calls - before, 6, "Targeted rechecks use one additional request per flagged image");
    assert.equal(detailResult.counts.kept, 1);
    assert.equal(detailResult.counts.unjudged, 1);
    assert.equal(detailResult.counts.moved, 1);
    assert.ok((await fs.readdir(detailRoot)).includes("tablet.jpg"));
    assert.ok((await fs.readdir(detailRoot)).includes("stethoscope.jpg"));
    assert.deepEqual(await fs.readdir(path.join(detailRoot, "_Rejected", detail.id)), ["label.jpg"]);
    console.log("Folder culling passed: 500-file archive, bounded concurrency, orientation, independent verdicts, file replacement, move recovery, credits, outages, restart and accounting.");
  } finally { global.fetch = originalFetch; }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
