/**
 * Pure Midjourney session and job rules. The Electron window in midjourney.js
 * uses these so a batch can be reasoned about without a live login.
 */

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SUBMIT_GAP_MS = 1500;

const LOGIN_BANNER =
  "Fai il login su Midjourney — la finestra si chiuderà da sola appena l'accesso è attivo (oppure chiudila tu, la sessione resta salvata)";

const COOKIE_NOISE =
  /^(?:cf_|__cf|_ga|_gid|_gcl|_hj|_fbp|_ttp|mp_|ajs_|ph_|__stripe|optanon|cookieyes)/i;

const AUTH_COOKIE = /session|auth|token|clerk|__client|jwt|sid|login|account|^mj|midjourney/i;

const FULL_IMAGE_RE = /\/([0-9a-f-]{8,})\/0_([0-3])\.(png|jpe?g|webp)(?:$|\?)/i;

function cookieName(cookie) {
  if (typeof cookie === "string") return cookie;
  return cookie && typeof cookie.name === "string" ? cookie.name : "";
}

function looksLikeGate(url, title) {
  const blob = `${url || ""} ${title || ""}`.toLowerCase();
  return /\/(login|sign-in|signin|auth\/|challenge)\b|accounts\.google|cdn-cgi|challenges\.cloudflare|just a moment|attention required|verify you are human/.test(
    blob,
  );
}

function isAuthCookie(name) {
  if (!name || COOKIE_NOISE.test(name)) return false;
  return AUTH_COOKIE.test(name);
}

/**
 * Collegato needs an auth cookie or a logged-in imagine page.
 * Any Midjourney cookie, even one we cannot name, is enough to let the batch start.
 */
function classifySession({ cookies = [], page = null } = {}) {
  const names = cookies.map(cookieName).filter(Boolean);
  const hasCookies = names.length > 0;
  const authCookie = names.some(isAuthCookie);
  const gate = page ? looksLikeGate(page.url, page.title) : false;
  const userId = Boolean(page && page.userId);
  const avatar = Boolean(page && page.avatar);
  const prompt = Boolean(page && page.prompt && page.signIn !== true);
  const dom = Boolean(page && !gate && (userId || avatar || prompt));
  const connected = Boolean(authCookie || dom);
  const ready = Boolean(connected || hasCookies);
  return { connected, ready, gate, hasCookies };
}

function createJobBook() {
  return { ids: [], jobs: {} };
}

function isFullImageUrl(url) {
  const match = FULL_IMAGE_RE.exec(String(url || ""));
  if (!match) return false;
  if (/grid|thumbnail|blur|progress|_[0-9]{2,4}_/i.test(match[0])) return false;
  return true;
}

/**
 * Pull job ids, completion, and the four full CDN files out of a response body.
 * This function is copied into the Midjourney page, so it cannot call helpers.
 */
function ingest(book, text) {
  if (!book) return book;
  if (!Array.isArray(book.ids)) book.ids = [];
  if (!book.jobs) book.jobs = {};
  const raw = text == null ? "" : typeof text === "string" ? text : JSON.stringify(text);
  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const ids = raw.match(uuidRe) || [];
  function keep(id) {
    const key = String(id || "").toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key)) return "";
    if (!book.jobs[key]) book.jobs[key] = { urls: {}, state: "" };
    if (!book.ids.includes(key)) book.ids.push(key);
    return key;
  }
  for (const id of ids) keep(id);
  const urlRe = /https?:\/\/cdn\.midjourney\.com\/[0-9a-f-]{36}\/0_[0-3]\.(?:png|jpe?g|webp)/gi;
  for (const url of raw.match(urlRe) || []) {
    const match = /\/([0-9a-f-]{8,})\/0_([0-3])\.(png|jpe?g|webp)/i.exec(url);
    if (!match) continue;
    if (/grid|thumbnail|blur|progress|_[0-9]{2,4}_/i.test(url)) continue;
    const key = keep(match[1]);
    if (!key) continue;
    const index = match[2];
    const current = book.jobs[key].urls[index];
    if (!current || (/\.jpe?g/i.test(url) && !/\.jpe?g/i.test(current))) book.jobs[key].urls[index] = url;
  }
  if (ids.length === 1) {
    const key = String(ids[0]).toLowerCase();
    const stateMatch = /"(?:current_status|status|event_type)"\s*:\s*"([^"]+)"/i.exec(raw);
    if (stateMatch && book.jobs[key]) book.jobs[key].state = stateMatch[1].toLowerCase();
  }
  return book;
}

function newJobIds(before, seen) {
  const known = new Set((before || []).map((id) => String(id).toLowerCase()));
  const fresh = [];
  for (const id of seen || []) {
    const key = String(id).toLowerCase();
    if (!known.has(key) && !fresh.includes(key)) fresh.push(key);
  }
  return fresh;
}

function fullImageUrls(jobId) {
  return [0, 1, 2, 3].map((index) => `https://cdn.midjourney.com/${jobId}/0_${index}.jpeg`);
}

function imageCandidates(jobId, hinted) {
  const groups = [[], [], [], []];
  for (const url of hinted || []) {
    const match = FULL_IMAGE_RE.exec(String(url));
    if (!match || !isFullImageUrl(url)) continue;
    groups[Number(match[2])].push(url);
  }
  for (let index = 0; index < 4; index += 1) {
    for (const ext of ["jpeg", "jpg", "png", "webp"]) {
      groups[index].push(`https://cdn.midjourney.com/${jobId}/0_${index}.${ext}`);
    }
  }
  return groups.map((urls) => [...new Set(urls)]);
}

function isJobFailed(job) {
  return /fail|cancel|error|banned|moderat/.test(String(job && job.state ? job.state : ""));
}

function isJobDone(job) {
  if (!job || isJobFailed(job)) return false;
  const state = String(job.state || "");
  if (/complete|success|^done$/.test(state) && !/incomplete/.test(state)) return true;
  return ["0", "1", "2", "3"].every((index) => Boolean(job.urls && job.urls[index]));
}

function createSubmitLock(gapMs = SUBMIT_GAP_MS) {
  let tail = Promise.resolve();
  return {
    run(task) {
      const gate = tail;
      let release = () => {};
      tail = new Promise((resolve) => {
        release = resolve;
      });
      return gate.then(task).finally(() => {
        setTimeout(release, gapMs);
      });
    },
  };
}

const PAGE_PROBE = `(() => {
  const textOf = (node) => (node && node.textContent ? node.textContent.trim() : "");
  const signIn = Array.from(document.querySelectorAll("a,button")).some((node) =>
    /^(sign in|log in|login|accedi|entra)$/i.test(textOf(node)),
  );
  const prompt = Boolean(
    document.querySelector("textarea, [contenteditable='true'], input[placeholder*='imagine' i], [data-testid*='prompt' i]"),
  );
  const avatar = Boolean(
    document.querySelector(
      "[class*='avatar' i], img[alt*='avatar' i], img[alt*='profile' i], [aria-label*='profile' i], [aria-label*='account' i], [data-testid*='avatar' i]",
    ),
  );
  let userId = "";
  for (const node of document.querySelectorAll("script")) {
    const text = node.textContent || "";
    if (!text.includes("initialAuthUser")) continue;
    try {
      const data = JSON.parse(text);
      if (data && data.initialAuthUser && data.initialAuthUser.id) userId = String(data.initialAuthUser.id);
    } catch (error) {}
  }
  return { url: location.href, title: document.title, prompt, avatar, userId, signIn };
})()`;

module.exports = {
  AUTH_COOKIE,
  CHROME_UA,
  LOGIN_BANNER,
  PAGE_PROBE,
  SUBMIT_GAP_MS,
  classifySession,
  createJobBook,
  createSubmitLock,
  fullImageUrls,
  imageCandidates,
  ingest,
  isAuthCookie,
  isFullImageUrl,
  isJobDone,
  isJobFailed,
  looksLikeGate,
  newJobIds,
};
