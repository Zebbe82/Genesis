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

const QUADRANT_RE =
  /cdn\.midjourney\.com\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/0_([0-3])(?:_\d+_N)?\.(?:png|jpe?g|webp)/i;
const STABLE_MS = 2500;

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
  const text = String(url || "");
  if (/grid|thumbnail|blur|progress/i.test(text)) return false;
  return QUADRANT_RE.test(text);
}

/**
 * Pull job ids, completion, and the four full CDN files out of a response body.
 * This function is copied into the Midjourney page, so it cannot call helpers.
 */
function ingest(book, text) {
  if (!book) return book;
  if (!Array.isArray(book.ids)) book.ids = [];
  if (!book.jobs) book.jobs = {};
  const now = Date.now();
  const idRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const urlRe =
    /https?:\/\/cdn\.midjourney\.com\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/0_([0-3])(?:_\d+_N)?\.(?:png|jpe?g|webp)(?:\?[^"'\s)]*)?/gi;
  function ensure(id) {
    const key = String(id || "").toLowerCase();
    if (!idRe.test(key)) return "";
    if (!book.jobs[key]) book.jobs[key] = { urls: {}, state: "", prompt: "", inProgress: false, firstCompleteAt: 0 };
    if (!book.ids.includes(key)) book.ids.push(key);
    return key;
  }
  function rank(url) {
    if (/\/0_[0-3]\.(?:jpe?g|png|webp)(?:$|\?)/i.test(String(url))) return 1000;
    const size = /_(\d+)_N\./i.exec(String(url));
    return size ? Number(size[1]) : 1;
  }
  function markComplete(key) {
    const job = book.jobs[key];
    if (!job) return;
    const ready = ["0", "1", "2", "3"].every((slot) => job.urls[slot]);
    if (ready && job.inProgress !== true && !job.firstCompleteAt) job.firstCompleteAt = now;
  }
  function putUrl(url) {
    const source = String(url || "");
    if (/grid|thumbnail|blur/i.test(source)) return;
    urlRe.lastIndex = 0;
    const match = urlRe.exec(source);
    if (!match) return;
    const key = ensure(match[1]);
    if (!key) return;
    const current = book.jobs[key].urls[match[2]];
    if (!current || rank(source) > rank(current)) book.jobs[key].urls[match[2]] = source;
    markComplete(key);
  }
  function absorbText(raw) {
    const source = String(raw || "");
    urlRe.lastIndex = 0;
    const urls = source.match(urlRe) || [];
    for (const url of urls) putUrl(url);
    const jobs = source.match(/\/jobs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
    for (const found of jobs) {
      const id = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(found);
      if (id) ensure(id[1]);
    }
  }
  function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (Array.isArray(node.cards)) {
      for (const card of node.cards) {
        const key = ensure(card && card.id);
        if (!key) continue;
        book.jobs[key].inProgress = Boolean(card.inProgress);
        if (card.inProgress) book.jobs[key].firstCompleteAt = 0;
        else markComplete(key);
      }
    }
    const id = String(node.id || node.job_id || node.jobId || "");
    const jobFields = ["prompt", "full_command", "current_status", "status", "event_type", "enqueue_time", "image_paths"];
    if (idRe.test(id) && jobFields.some((name) => node[name] != null)) {
      const key = ensure(id);
      const state = node.current_status || (typeof node.status === "string" ? node.status : "") || node.event_type;
      if (state && key) book.jobs[key].state = String(state).toLowerCase();
      const prompt = node.full_command || node.prompt;
      if (prompt && key) book.jobs[key].prompt = String(prompt);
    }
    for (const value of Object.values(node)) {
      if (typeof value === "string") absorbText(value);
      else if (value && typeof value === "object") walk(value);
    }
  }
  if (typeof text === "string") {
    absorbText(text);
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") walk(parsed);
    } catch (error) {
      // Fragments still contribute the CDN URLs collected above.
    }
    return book;
  }
  walk(text);
  return book;
}

function claimNewJob(options) {
  const known = new Set([...(options.known || []), ...(options.claimed || [])].map((id) => String(id).toLowerCase()));
  const book = options.book || { ids: [], jobs: {} };
  const fresh = (book.ids || []).map((id) => String(id).toLowerCase()).filter((id) => id && !known.has(id));
  const needle = String(options.prompt || "").trim().toLowerCase().slice(0, 80);
  if (needle.length >= 12) {
    const matched = fresh.find((id) => {
      const prompt = String(book.jobs && book.jobs[id] && book.jobs[id].prompt ? book.jobs[id].prompt : "").toLowerCase();
      if (!prompt) return false;
      return prompt.includes(needle.slice(0, 40)) || needle.includes(prompt.slice(0, 40));
    });
    if (matched) return matched;
  }
  return fresh[0] || "";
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
  function push(index, url) {
    if (index < 0 || index > 3 || !url || groups[index].includes(url)) return;
    groups[index].push(url);
  }
  for (let index = 0; index < 4; index += 1) {
    push(index, `https://cdn.midjourney.com/${jobId}/0_${index}.jpeg`);
    push(index, `https://cdn.midjourney.com/${jobId}/0_${index}.png`);
    push(index, `https://cdn.midjourney.com/${jobId}/0_${index}.webp`);
    push(index, `https://cdn.midjourney.com/${jobId}/0_${index}_2048_N.webp`);
    push(index, `https://cdn.midjourney.com/${jobId}/0_${index}_2048_N.jpeg`);
    push(index, `https://cdn.midjourney.com/${jobId}/0_${index}_1024_N.webp`);
  }
  for (const url of hinted || []) {
    const match = /\/0_([0-3])(?:_(\d+)_N)?\./i.exec(String(url));
    if (!match || !isFullImageUrl(url)) continue;
    const index = Number(match[1]);
    if (match[2] === "384" || match[2] === "640") {
      push(index, String(url).replace(/_384_N/gi, "_2048_N").replace(/_640_N/gi, "_2048_N"));
      push(index, String(url).replace(/_384_N/gi, "_1024_N").replace(/_640_N/gi, "_1024_N"));
    }
    push(index, String(url));
  }
  return groups;
}

function isJobFailed(job) {
  return /fail|cancel|error|banned|moderat/.test(String(job && job.state ? job.state : ""));
}

function isJobDone(job, now = Date.now()) {
  if (!job || isJobFailed(job)) return false;
  const urls = job.urls || {};
  if (!["0", "1", "2", "3"].every((index) => Boolean(urls[index]))) return false;
  const state = String(job.state || "");
  if (/complete|success|^done$/.test(state) && !/incomplete/.test(state)) return true;
  if (job.probed === true) return true;
  if (job.inProgress === true) return false;
  return Boolean(job.firstCompleteAt) && now - job.firstCompleteAt >= STABLE_MS;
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
  STABLE_MS,
  claimNewJob,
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
