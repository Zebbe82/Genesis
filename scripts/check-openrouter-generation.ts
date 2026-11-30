import assert from "node:assert/strict";
import test from "node:test";
import { generateImage, OpenRouterImageError, isOpenRouterCreditError } from "../src/lib/openrouter";

test("OpenRouter image generation deadlines and retries", async (t) => {
  const original = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "fixture-openrouter";
  t.after(() => { if (original === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = original; });
  const generation = "https://openrouter.ai/api/v1/images";
  const url = "https://example.invalid/generated.jpg";
  const options = { modelId: "qwen/qwen-image-2.1-turbo", prompt: "Studio photo of a mug", aspectRatio: "1:1" };

  await t.test("deadlines cover both the request and its body even when the batch has a Stop signal", async (t) => {
    let calls = 0;
    let bodyPending = false;
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 180_000);
      const timer = new AbortController();
      setTimeout(() => timer.abort(new DOMException("Deadline", "TimeoutError")), 20);
      return timer.signal;
    });
    t.mock.method(globalThis, "fetch", async (endpoint: string, init: RequestInit) => {
      assert.equal(endpoint, generation);
      calls++;
      const signal = init.signal!;
      if (bodyPending) {
        return new Response(new ReadableStream({
          start(stream) { signal.addEventListener("abort", () => stream.error(signal.reason), { once: true }); },
        }));
      }
      return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    const stop = new AbortController();
    for (const phase of [false, true]) {
      bodyPending = phase;
      await assert.rejects(generateImage({ ...options, signal: stop.signal }), /timed out after 3 minutes/);
    }
    assert.equal(calls, 2);
    assert.equal(stop.signal.aborted, false);
  });

  await t.test("a temporary download failure retries the original URL with one generation request", async (t) => {
    const calls: string[] = [];
    const bytes = Buffer.from("image");
    t.mock.method(globalThis, "fetch", async (endpoint: string) => {
      calls.push(endpoint);
      if (endpoint === generation) return Response.json({ data: [{ url }] });
      if (calls.length === 2) return new Response(null, { status: 503 });
      return new Response(bytes);
    });
    assert.deepEqual(await generateImage(options), bytes);
    assert.deepEqual(calls, [generation, url, url]);
  });

  await t.test("unknown generation outcomes and expired downloads are not resubmitted", async (t) => {
    const responses = [
      () => new Response(null, { status: 503 }),
      () => { throw new TypeError("Network failure"); },
      () => new Response("invalid json"),
      () => Response.json({ data: [{ url }] }),
    ];
    let posts = 0;
    let downloads = 0;
    t.mock.method(globalThis, "fetch", async (endpoint: string) => {
      if (endpoint === generation) return responses[posts++]();
      assert.equal(endpoint, url);
      downloads++;
      return new Response(null, { status: 403 });
    });
    for (let n = 1; n <= responses.length; n++) {
      await assert.rejects(generateImage(options), OpenRouterImageError);
      assert.equal(posts, n);
    }
    assert.equal(downloads, 1);
  });

  await t.test("429 is retried on the selected model and credits still stop the request", async (t) => {
    const models: string[] = [];
    t.mock.method(globalThis, "fetch", async (endpoint: string, init: RequestInit) => {
      assert.equal(endpoint, generation);
      models.push(JSON.parse(String(init.body)).model);
      if (models.length === 1) return new Response(null, { status: 429, headers: { "retry-after": "0" } });
      return new Response(null, { status: 402 });
    });
    await assert.rejects(generateImage(options), isOpenRouterCreditError);
    assert.deepEqual(models, [options.modelId, options.modelId]);
  });

  await t.test("Stop aborts an active download and cancels a scheduled generation retry", async (t) => {
    let requests = 0;
    let limit = false;
    let started!: () => void;
    t.mock.method(globalThis, "fetch", async (endpoint: string, init: RequestInit) => {
      requests++;
      if (limit) {
        setImmediate(started);
        return new Response(null, { status: 429, headers: { "retry-after": "30" } });
      }
      if (endpoint === generation) return Response.json({ data: [{ url }] });
      assert.equal(endpoint, url);
      const signal = init.signal!;
      started();
      return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    for (const phase of [false, true]) {
      limit = phase;
      requests = 0;
      const workInProgress = new Promise<void>(resolve => { started = resolve; });
      const stop = new AbortController();
      const work = generateImage({ ...options, signal: stop.signal });
      await workInProgress;
      stop.abort();
      await assert.rejects(work, { name: "AbortError" });
      assert.equal(requests, limit ? 1 : 2);
    }
  });
});
