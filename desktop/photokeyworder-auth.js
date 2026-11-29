const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");

const PAIR_URL = "https://www.photokeyworder.ai/desktop/pk-genesis/pair/";
const POLL_URL = "https://www.photokeyworder.ai/desktop/pk-genesis/poll.php";
const CREDITS_URL = "https://api.photokeyworder.ai/v1/account/credits.php";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function replaceJson(file, value) {
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function validKey(value) {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= 500 && !/[\r\n]/.test(value);
}

function waitForPoll(delay, signal) {
  return sleep(delay, undefined, { signal });
}

function createPhotoKeyworderAuth({ userData, safeStorage, openExternal, removeLegacy, request = fetch, wait = waitForPoll }) {
  const accountPath = path.join(userData, "photokeyworder-account.json");
  const legacyPath = path.join(userData, "secrets.json");
  let activeLogin;

  function secureStorageAvailable() {
    return safeStorage.isEncryptionAvailable() &&
      (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
  }

  function legacyAccount() {
    const stored = readJson(legacyPath);
    const key = stored?.photokeyworder;
    if (!validKey(key)) return null;
    return { key: key.trim(), mode: "manual", userId: null, email: null,
      ...(stored.photoKeyworderConnectionId && { connectionId: stored.photoKeyworderConnectionId }) };
  }

  function removeLegacyKey() {
    const legacy = readJson(legacyPath);
    if (!legacy || !Object.hasOwn(legacy, "photokeyworder")) return;
    delete legacy.photokeyworder;
    delete legacy.photoKeyworderConnectionId;
    replaceJson(legacyPath, legacy);
  }
  const clearLegacyKey = removeLegacy ?? removeLegacyKey;

  function getSession() {
    try {
      const saved = readJson(accountPath);
      if (saved) {
        if (!secureStorageAvailable()) return { state: "locked" };
        const { mode, userId, email, encryptedKey } = saved;
        const key = safeStorage.decryptString(Buffer.from(encryptedKey, "base64"));
        if (!validKey(key)) return { state: "locked" };
        return { state: "connected", mode, userId, email, key, ...(saved.connectionId && { connectionId: saved.connectionId }) };
      }
      const account = legacyAccount();
      return account ? { state: "connected", ...account } : { state: "disconnected" };
    } catch {
      return { state: "locked" };
    }
  }

  function saveAccount(key, account) {
    const ciphertext = safeStorage.encryptString(key);
    if (safeStorage.decryptString(ciphertext) !== key) throw new Error("PhotoKeyworder key could not be encrypted.");
    replaceJson(accountPath, { ...account, encryptedKey: ciphertext.toString("base64") });
  }

  function migrate() {
    try {
      if (!secureStorageAvailable()) return;
      const legacy = legacyAccount();
      if (!legacy) return;
      const { key, ...account } = legacy;
      if (!readJson(accountPath)) saveAccount(key, account);
      if (getSession().state === "connected") removeLegacyKey();
    } catch {
      // Keep the usable legacy copy when migration fails. Retry on the next launch.
    }
  }

  async function login() {
    if (activeLogin) return { error: "A PhotoKeyworder connection is already in progress." };
    if (!secureStorageAvailable()) return { error: "Unlock your system credential store and try again." };
    const controller = new AbortController();
    activeLogin = controller;
    const deadline = AbortSignal.timeout(600_000);
    const signal = AbortSignal.any([controller.signal, deadline]);
    const token = randomBytes(32).toString("hex");
    try {
      await openExternal(`${PAIR_URL}?token=${token}`);
      while (true) {
        await wait(2500, signal);
        let response;
        let data;
        try {
          response = await request(`${POLL_URL}?token=${token}`, {
            headers: { Accept: "application/json" }, redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          });
          if (response.ok) data = await response.json();
        } catch {
          signal.throwIfAborted();
          continue;
        }
        signal.throwIfAborted();
        if (!response.ok) {
          if ([401, 403, 404, 410].includes(response.status)) return { error: "PhotoKeyworder connection is unavailable. Try again later." };
          continue;
        }
        if (data?.status === "pending") continue;
        if (data?.status === "expired") return { error: "This connection expired. Start a new connection." };
        if (data?.status !== "completed" || !validKey(data.api_key) ||
            !Number.isSafeInteger(data.user_id) || data.user_id <= 0) {
          return { error: "PhotoKeyworder could not complete the connection. Try again." };
        }

        const key = data.api_key.trim();
        const account = { mode: "paired", userId: data.user_id, email: typeof data.email === "string" ? data.email.trim() || null : null };
        // A temporary balance outage does not invalidate a completed pairing. A rejected key does.
        const balance = await request(CREDITS_URL, {
          headers: { Accept: "application/json", Authorization: `Bearer ${key}` }, redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        }).catch(() => null);
        signal.throwIfAborted();
        await balance?.body?.cancel().catch(() => {});
        signal.throwIfAborted();
        if (balance?.status === 401 || balance?.status === 403) return { error: "PhotoKeyworder rejected this connection. Try again." };
        saveAccount(key, { ...account, connectionId: randomUUID() });
        await Promise.resolve().then(clearLegacyKey).catch(() => {});
        return { connected: true };
      }
    } catch {
      if (controller.signal.aborted) return { cancelled: true };
      if (deadline.aborted) return { error: "The connection timed out. Start a new connection." };
      return { error: "Could not open or save the PhotoKeyworder connection. Try again." };
    } finally {
      activeLogin = undefined;
    }
  }

  function cancel() {
    activeLogin?.abort();
  }

  async function disconnect() {
    cancel();
    try {
      await clearLegacyKey();
      fs.rmSync(accountPath, { force: true });
      return { disconnected: true };
    } catch {
      return { error: "Could not disconnect this computer. Try again." };
    }
  }

  return { migrate, login, cancel, disconnect, getSession };
}

// The Next.js child shares a private pipe with Electron. Only this process decrypts the key on disk.
async function startPhotoKeyworderBroker(getSession, tempDir) {
  const id = randomBytes(12).toString("hex");
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\genesis-pk-${id}` : path.join(tempDir, `pk-${id}.sock`);
  const secret = randomBytes(32).toString("hex");
  const server = http.createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/session" || request.headers.authorization !== `Bearer ${secret}`) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(getSession()));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  return { socket, secret, close: () => server.close() };
}

module.exports = { createPhotoKeyworderAuth, startPhotoKeyworderBroker };
