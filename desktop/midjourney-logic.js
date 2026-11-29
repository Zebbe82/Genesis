/**
 * Pure Midjourney session and job rules. The Electron window in midjourney.js
 * uses these so a batch can be reasoned about without a live login.
 */

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SUBMIT_GAP_MS = 1500;

const LOGIN_BANNER =
  "Sign in to Midjourney. This window closes when Genesis confirms your connection.";

const COOKIE_NOISE =
  /^(?:cf_|__cf|_ga|_gid|_gcl|_hj|_fbp|_ttp|mp_|ajs_|ph_|__stripe|optanon|cookieyes)/i;

const AUTH_COOKIE = /session|auth|token|clerk|__client|jwt|sid|login|account|^mj|midjourney/i;

const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The site's own job-status call is rejected without this field. */
const JOB_STATUS_SOURCE = "useJobSubmitter_fetchJobStatus";

/**
 * Full-size files per grid slot, best first. The CDN caches a 404 for a file
 * that was requested before the job finished, so later extensions are fallbacks.
 */
const FULL_IMAGE_EXTENSIONS = ["png", "jpeg", "jpg", "webp"];

function cookieName(cookie) {
  if (typeof cookie === "string") return cookie;
  return cookie && typeof cookie.name === "string" ? cookie.name : "";
}

function looksLikeVerification(url, title) {
  const blob = `${url || ""} ${title || ""}`.toLowerCase();
  return /cdn-cgi|challenges\.cloudflare|just a moment|attention required|verify you are human/.test(blob);
}

function looksLikeGate(url, title) {
  return looksLikeVerification(url, title) ||
    /\/(login|sign-in|signin|auth\/|challenge)\b|accounts\.google/i.test(url || "");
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
  const gate = Boolean(page && (page.gate || looksLikeGate(page.url, page.title)));
  const userId = Boolean(page && page.userId);
  const avatar = Boolean(page && page.avatar);
  const prompt = Boolean(page && page.prompt && page.signIn !== true);
  const dom = Boolean(page && !gate && (userId || avatar || prompt));
  const connected = Boolean(!gate && (authCookie || dom));
  const ready = Boolean(!gate && (connected || hasCookies));
  return { connected, ready, gate, hasCookies };
}

function isJobId(value) {
  return JOB_ID_RE.test(String(value || ""));
}

/** The body the website sends to /api/submit-jobs for one imagine prompt. */
function submitBody(prompt, mode, userId) {
  return {
    f: { mode: mode === "relaxed" ? "relaxed" : "fast", private: false },
    channelId: `singleplayer_${userId}`,
    metadata: {
      isMobile: null,
      imagePrompts: 0,
      imageReferences: 0,
      characterReferences: 0,
      depthReferences: 0,
      lightboxOpen: null,
    },
    t: "imagine",
    prompt,
  };
}

function failureText(entry) {
  if (!entry || typeof entry !== "object") return "";
  for (const key of ["message", "error", "reason", "type"]) {
    if (typeof entry[key] === "string" && entry[key].trim()) return entry[key].trim().slice(0, 200);
  }
  try {
    return JSON.stringify(entry).slice(0, 200);
  } catch {
    return "";
  }
}

/** The job id comes from the submit response. Nothing on the page is guessed. */
function readSubmitResult(status, body) {
  if (status === 401 || status === 403) return { error: "session" };
  if (!(status >= 200 && status < 300)) return { error: "failed", detail: `submit ${status}` };
  const success = body && Array.isArray(body.success) ? body.success[0] : null;
  if (success && isJobId(success.job_id)) {
    return { jobId: String(success.job_id).toLowerCase(), queued: success.is_queued === true };
  }
  const failure = body && Array.isArray(body.failure) ? body.failure[0] : null;
  if (failure) return { error: "failed", detail: failureText(failure) || "rejected" };
  return { error: "failed", detail: "no job id" };
}

/** done, failed or running for one /api/job-status record. */
function jobState(record) {
  const status = String(record && record.current_status ? record.current_status : "").toLowerCase();
  if (status === "completed") return "done";
  if (/fail|error|cancel|moderat|ban|reject|block|abort/.test(status)) return "failed";
  return "running";
}

function readJobStatus(jobId, status, body) {
  if (status === 401 || status === 403) return { error: "session" };
  if (!(status >= 200 && status < 300)) return { error: "failed", detail: `status ${status}` };
  const list = Array.isArray(body) ? body : [];
  const key = String(jobId || "").toLowerCase();
  const record = list.find((item) => item && String(item.id || "").toLowerCase() === key);
  if (!record) return { state: "missing" };
  return { state: jobState(record), status: String(record.current_status || "") };
}

function fullImageCandidates(jobId) {
  return [0, 1, 2, 3].map((index) =>
    FULL_IMAGE_EXTENSIONS.map((ext) => `https://cdn.midjourney.com/${jobId}/0_${index}.${ext}`),
  );
}

/** First submit-jobs answer captured after the typed fallback. */
function capturedJobId(seen) {
  for (const entry of seen || []) {
    const result = readSubmitResult(entry && entry.status, entry && entry.body);
    if (result.jobId) return result;
    if (result.error) return result;
  }
  return null;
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
    document.querySelector("#desktop_input_bar, textarea, [contenteditable='true'], input[placeholder*='imagine' i], [data-testid*='prompt' i]"),
  );
  const avatar = Boolean(
    document.querySelector(
      "[class*='avatar' i], img[alt*='avatar' i], img[alt*='profile' i], [aria-label*='profile' i], [aria-label*='account' i], [data-testid*='avatar' i]",
    ),
  );
  const gate = Boolean(document.querySelector("#challenge-form, #challenge-running, #cf-challenge-running"));
  return { url: location.href, title: document.title, prompt, avatar, userId: "", signIn, gate };
})()`;

module.exports = {
  AUTH_COOKIE,
  CHROME_UA,
  FULL_IMAGE_EXTENSIONS,
  JOB_STATUS_SOURCE,
  LOGIN_BANNER,
  PAGE_PROBE,
  SUBMIT_GAP_MS,
  capturedJobId,
  classifySession,
  createSubmitLock,
  fullImageCandidates,
  isAuthCookie,
  isJobId,
  jobState,
  looksLikeGate,
  looksLikeVerification,
  readJobStatus,
  readSubmitResult,
  submitBody,
};
