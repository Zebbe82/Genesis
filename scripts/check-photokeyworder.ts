import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { createPhotoKeyworderAuth, startPhotoKeyworderBroker } from "../desktop/photokeyworder-auth.js";
import { DELETE, GET, POST } from "../src/app/api/photokeyworder/session/route";
import { DEFAULT_KEYWORDING_OPTIONS } from "../src/lib/keywording-options";
import { keywordImage, photoKeyworderAccount } from "../src/lib/photokeyworder";

const local = "http://127.0.0.1/api/photokeyworder/session";
const manualKey = "pk-fixture-manual";
const pairedKey = "pk-fixture-paired";
const connected = { status: "completed", api_key: pairedKey, user_id: 123, email: "" };

test("PK-Genesis pairing preserves saved access until replacement succeeds", async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-pk-"));
  const secretsFile = path.join(userData, "secrets.json");
  const accountFile = path.join(userData, "photokeyworder-account.json");
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  fs.writeFileSync(secretsFile, JSON.stringify({ photokeyworder: manualKey, openrouter: "sk-or-fixture" }));
  const safeStorage = {
    isEncryptionAvailable: () => unlocked,
    getSelectedStorageBackend: () => "kwallet",
    encryptString: (key: string) => Buffer.from(key.split("").reverse().join("")),
    decryptString: (ciphertext: Buffer) => ciphertext.toString().split("").reverse().join(""),
  };
  let unlocked = false;
  let poll: () => Response | Promise<Response> = () => Response.json({ status: "expired" });
  let creditStatus = 200;
  const opened: string[] = [];
  const waited: number[] = [];
  const auth = createPhotoKeyworderAuth({
    userData, safeStorage,
    removeLegacy: undefined,
    openExternal: async (url: string) => { opened.push(url); },
    wait: async (ms: number, signal: AbortSignal) => {
      waited.push(Number(ms));
      signal.throwIfAborted();
    },
    request: async (url, init) => {
      const target = new URL(String(url));
      if (target.pathname === "/desktop/pk-genesis/poll.php") {
        assert.equal(target.searchParams.get("token"), new URL(opened.at(-1)!).searchParams.get("token"));
        return poll();
      }
      assert.equal(target.href, "https://api.photokeyworder.ai/v1/account/credits.php");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${pairedKey}`);
      return Response.json({ success: creditStatus === 200, credits_left: 0 }, { status: creditStatus });
    },
  });

  auth.migrate();
  assert.equal(auth.getSession().key, manualKey);
  assert.ok((await auth.login()).error);
  assert.equal(opened.length, 0);

  unlocked = true;
  auth.migrate();
  assert.equal(auth.getSession().key, manualKey);
  assert.equal(JSON.parse(fs.readFileSync(secretsFile, "utf8")).photokeyworder, undefined);
  assert.equal(fs.readFileSync(accountFile, "utf8").includes(manualKey), false);
  const migratedBytes = fs.readFileSync(accountFile);
  assert.match((await auth.login()).error ?? "", /expired/);
  assert.deepEqual(fs.readFileSync(accountFile), migratedBytes);

  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 600_000 ? AbortSignal.abort() : originalTimeout(ms));
  assert.match((await auth.login()).error ?? "", /timed out/);
  t.mock.restoreAll();

  let signalPollStarted!: () => void;
  const pollStarted = new Promise<void>((resolve) => { signalPollStarted = resolve; });
  let finishPoll!: (data: Response) => void;
  poll = () => new Promise((resolve) => {
    finishPoll = resolve;
    signalPollStarted();
  });
  const pending = auth.login();
  await pollStarted;
  assert.ok((await auth.login()).error);
  assert.equal(auth.getSession().key, manualKey);
  auth.cancel();
  finishPoll(Response.json(connected));
  assert.deepEqual(await pending, { cancelled: true });
  assert.deepEqual(fs.readFileSync(accountFile), migratedBytes);

  poll = () => Response.json({ ...connected, user_id: 0 });
  assert.ok((await auth.login()).error);
  assert.deepEqual(fs.readFileSync(accountFile), migratedBytes);

  poll = () => Response.json(connected);
  creditStatus = 401;
  assert.match((await auth.login()).error ?? "", /rejected/);
  assert.deepEqual(fs.readFileSync(accountFile), migratedBytes);
  creditStatus = 200;

  let polls = 0;
  poll = () => Response.json(polls++ === 0 ? { status: "pending" } : connected);
  assert.deepEqual(await auth.login(), { connected: true });
  assert.equal(polls, 2);
  assert.ok(waited.every((ms) => ms === 2500));
  assert.ok(opened.every((url) => /^https:\/\/www\.photokeyworder\.ai\/desktop\/pk-genesis\/pair\/\?token=[a-f0-9]{64}$/.test(url)));
  assert.equal(new Set(opened).size, opened.length);
  assert.equal(fs.readFileSync(accountFile, "utf8").includes(pairedKey), false);

  const restarted = createPhotoKeyworderAuth({ userData, safeStorage, removeLegacy: undefined, openExternal: async () => {} });
  const connectionId = auth.getSession().connectionId;
  assert.ok(connectionId);
  assert.deepEqual(restarted.getSession(), { state: "connected", mode: "paired", userId: 123, email: null, key: pairedKey, connectionId });
  unlocked = false;
  assert.deepEqual(restarted.getSession(), { state: "locked" });
  assert.equal(fs.existsSync(accountFile), true);
  unlocked = true;

  const broker = await startPhotoKeyworderBroker(restarted.getSession, userData);
  t.after(() => broker.close());
  const env = {
    GENESIS_PK_SOCKET: broker.socket,
    GENESIS_PK_BROKER_SECRET: broker.secret,
    LOTTO_SECRETS_PATH: secretsFile,
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }

  let balanceRequests = 0;
  let keywordRequests = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${pairedKey}`);
    if (input.endsWith("/v1/account/credits.php")) {
      balanceRequests += 1;
      return Response.json({ success: creditStatus === 200, credits_left: 0 }, { status: creditStatus });
    }
    assert.equal(input, "https://api.photokeyworder.ai/v1/images/");
    keywordRequests += 1;
    return Response.json({ success: true, title: "Sample", keywords: ["sample"], credits_left: 7 });
  });

  const publicAccount = await (await GET(new Request(`${local}?balance=1`))).text();
  assert.equal(JSON.parse(publicAccount).credits, 0);
  assert.equal(JSON.parse(publicAccount).userId, 123);
  assert.equal(publicAccount.includes(pairedKey), false);
  assert.equal(balanceRequests, 1);

  creditStatus = 503;
  assert.equal((await photoKeyworderAccount("force")).balance, "unavailable");
  assert.equal(restarted.getSession().key, pairedKey);
  creditStatus = 401;
  assert.equal((await photoKeyworderAccount("force")).state, "revoked");
  assert.equal(restarted.getSession().key, pairedKey);
  creditStatus = 200;

  assert.equal((await photoKeyworderAccount("force")).state, "connected");
  const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: "black" } }).jpeg().toBuffer();
  const keywords = await keywordImage({ jpeg, filename: "sample.jpg", options: DEFAULT_KEYWORDING_OPTIONS });
  assert.equal(keywords.creditsLeft, 7);
  assert.equal(keywordRequests, 1);

  assert.equal((await POST(new Request(local, { method: "POST" }))).status, 405);
  assert.equal(DELETE(new Request(local, { method: "DELETE" })).status, 405);
  assert.equal(DELETE(new Request(local, { method: "DELETE", headers: { Authorization: `Bearer ${broker.secret}` } })).status, 200);
  assert.deepEqual(await restarted.disconnect(), { disconnected: true });
  assert.equal(JSON.parse(await (await GET(new Request(local))).text()).state, "disconnected");
  assert.equal(fs.existsSync(accountFile), false);
  assert.equal(JSON.parse(fs.readFileSync(secretsFile, "utf8")).openrouter, "sk-or-fixture");
});
