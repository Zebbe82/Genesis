/** A normal browser verification, completed by the user. Never solves challenges. */
const CDN_ORIGIN = "https://cdn.midjourney.com";
const VERIFY_MS = 55000;
const VERIFICATION_GRACE_MS = 8000;
function validImageUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === CDN_ORIGIN && !url.username && !url.password &&
      /^\/[a-f0-9-]{36}\/0_[0-3]\.(png|jpe?g|webp)$/i.test(url.pathname);
  } catch { return false; }
}
function createCdnVerifier(adapter) {
  let blocked = false;
  let blockedAt = 0;
  let failed = false;
  let pending = null;
  let lastUrl = null;
  let userRequested = false;
  function requireVerification(url) {
    if (!validImageUrl(url)) throw new Error("Invalid Midjourney image verification URL");
    if (!blocked) {
      blockedAt = (adapter.now || Date.now)();
      failed = false;
    }
    blocked = true;
    lastUrl = url;
  }
  function wait(refresh = false) {
    if (pending) return pending;
    if (!lastUrl) return Promise.reject(new Error("No Midjourney image verification URL"));
    pending = (async () => {
      const deadline = (adapter.now || Date.now)() + (adapter.timeoutMs ?? VERIFY_MS);
      const win = await adapter.open(lastUrl, refresh);
      let prompted = false;
      while ((adapter.now || Date.now)() < deadline) {
        const state = await adapter.probe(win);
        if (!state || state.closed) throw new Error("Midjourney download verification window was closed.");
        if (state.origin === CDN_ORIGIN && state.loaded && !state.gate) {
          blocked = false;
          await adapter.ready(win);
          return win;
        }
        // Background downloads never show or focus a browser window, including
        // while the CDN page is still loading. Only the user's button can do so.
        if (userRequested && !prompted) { prompted = true; await adapter.prompt(win); }
        await adapter.pause(500);
      }
      throw new Error("Complete the Cloudflare verification using Open verification window in Genesis. This job has not been regenerated.");
    })().catch(error => {
      failed = true;
      throw error;
    }).finally(() => { pending = null; userRequested = false; });
    return pending;
  }
  function show() {
    userRequested = true;
    return wait(true);
  }
  return {
    requireVerification, wait, show,
    get blocked() { return blocked; },
    get actionRequired() {
      return blocked && (failed || (adapter.now || Date.now)() - blockedAt >= VERIFICATION_GRACE_MS);
    },
    get pending() { return Boolean(pending); },
  };
}
module.exports = { CDN_ORIGIN, VERIFY_MS, VERIFICATION_GRACE_MS, validImageUrl, createCdnVerifier };
