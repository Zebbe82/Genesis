/** Network-only image transfer rules, testable without Electron or a live MJ account. */
const REQUEST_MS = 12000;
const PAGE_MS = 8000;
const TOTAL_MS = 75000;
const MAX_IMAGE_BYTES = 60 * 1024 * 1024;

function imageBytes(type, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > MAX_IMAGE_BYTES) return null;
  const mime = String(type || "").toLowerCase();
  if (mime && !mime.startsWith("image/") && !mime.includes("octet-stream")) return null;
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  const avif = bytes.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(bytes.toString("ascii", 8, 32));
  return png || jpeg || webp || avif ? bytes : null;
}

function bounded(run, milliseconds) {
  const controller = new AbortController();
  let timer;
  return Promise.race([
    Promise.resolve().then(() => run(controller.signal, milliseconds)),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const error = new Error("download timeout");
        error.name = "TimeoutError";
        reject(error);
      }, milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function downloadImageCandidates(candidates, options) {
  const deadline = Date.now() + (options.totalMs ?? TOTAL_MS);
  const diagnostics = [];
  for (const url of candidates) {
    const name = new URL(url).pathname.split("/").pop();
    for (const [route, fetcher, limit] of [
      [options.sessionLabel || "session", options.sessionFetch, options.requestMs ?? REQUEST_MS],
      ["page", options.pageFetch, options.pageMs ?? PAGE_MS],
    ]) {
      if (!fetcher) continue;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { bytes: null, diagnostics: [...diagnostics, "download deadline reached"] };
      try {
        const response = await bounded((signal, ms) => fetcher(url, signal, ms), Math.min(limit, remaining));
        if (response.challenge === true) {
          diagnostics.push(`${name} ${route}: Cloudflare verification required (HTTP ${response.status})`);
          return { bytes: null, challengeUrl: url, diagnostics };
        }
        if (response.status >= 200 && response.status < 300) {
          const bytes = imageBytes(response.type, response.bytes);
          if (bytes) return { bytes, diagnostics: [...diagnostics, `${name} ${route}: OK (${bytes.length} bytes)`] };
          diagnostics.push(`${name} ${route}: invalid image (${response.bytes?.length ?? 0} bytes, ${response.type || "no MIME"})`);
        } else {
          diagnostics.push(`${name} ${route}: HTTP ${response.status}`);
          if (response.status === 404) break;
        }
      } catch (error) {
        diagnostics.push(`${name} ${route}: ${String(error?.message || "network failure").replace(/[\r\n]/g, " ").slice(0, 180)}`);
      }
    }
  }
  return { bytes: null, diagnostics };
}

module.exports = { downloadImageCandidates, imageBytes, REQUEST_MS, PAGE_MS, TOTAL_MS, MAX_IMAGE_BYTES };
