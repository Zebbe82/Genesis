import assert from "node:assert/strict";
import { generateImage, IMAGE_FAILOVER_MODELS, TEMPORARY_PROVIDER_MESSAGE } from "../src/lib/openrouter";

process.env.OPENROUTER_API_KEY = "sk-or-test";
const realFetch = globalThis.fetch;
const png = Buffer.from("png-bytes");
const primary = "microsoft/mai-image-2.7-flash";

type Call = { url: string; model?: string; signal?: AbortSignal };
function mock(answer: (call: Call, index: number) => Promise<Response> | Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), signal: init?.signal ?? undefined };
    if (typeof init?.body === "string") call.model = JSON.parse(init.body).model;
    calls.push(call);
    return answer(call, calls.length - 1);
  }) as typeof fetch;
  return calls;
}
const ok = () => Response.json({ data: [{ b64_json: png.toString("base64") }] });
/** Never answers until its signal fires, like a provider that hangs. */
const hang = (call: Call) => new Promise<Response>((_resolve, reject) => {
  call.signal?.addEventListener("abort", () => reject(call.signal?.reason), { once: true });
});

async function main() {
  try {
    // The Stop signal no longer replaces the 3-minute cap: both are combined.
    {
      const stop = new AbortController();
      const calls = mock(() => ok());
      assert.deepEqual(await generateImage({ modelId: primary, prompt: "A mug", aspectRatio: "1:1", signal: stop.signal }), png);
      assert.ok(calls[0].signal && calls[0].signal !== stop.signal, "fetch gets a combined signal");
    }

    // Stop also cancels the download of a URL result, with no retry.
    {
      const stop = new AbortController();
      const calls = mock((call) => call.url.includes("cdn.example") ? hang(call) : Response.json({ data: [{ url: "https://cdn.example/a.png" }] }));
      const pending = generateImage({ modelId: primary, prompt: "A mug", aspectRatio: "1:1", signal: stop.signal });
      setTimeout(() => stop.abort(), 20);
      await assert.rejects(pending, (error: Error) => error.name === "AbortError");
      assert.equal(calls.length, 2);
    }

    // A rejected prompt is not retried and never reaches the failover models.
    {
      const calls = mock(() => new Response('{"error":{"message":"prompt rejected"}}', { status: 400 }));
      await assert.rejects(generateImage({ modelId: primary, prompt: "A mug", aspectRatio: "1:1" }), /Generation 400/);
      assert.equal(calls.length, 1);
    }

    // Temporary errors: three tries, then the failover model, which is logged.
    {
      const notes: string[] = [];
      const calls = mock((call) => call.model === primary ? new Response("busy", { status: 503 }) : ok());
      const image = await generateImage({ modelId: primary, prompt: "A mug", aspectRatio: "1:1",
        onDiagnostic: (_level, message) => notes.push(message) });
      assert.deepEqual(image, png);
      assert.deepEqual(calls.map((call) => call.model), [primary, primary, primary, IMAGE_FAILOVER_MODELS[0]]);
      assert.ok(notes.some((note) => note.includes(`failover model ${IMAGE_FAILOVER_MODELS[0]} instead of ${primary}`)), notes.join("\n"));
    }

    // A dropped connection counts as temporary; a Stop during the wait ends at once.
    {
      const stop = new AbortController();
      const calls = mock(() => { throw new TypeError("fetch failed"); });
      const pending = generateImage({ modelId: primary, prompt: "A mug", aspectRatio: "1:1", signal: stop.signal });
      setTimeout(() => stop.abort(), 100);
      await assert.rejects(pending, (error: Error) => error.name === "AbortError" && error.message !== TEMPORARY_PROVIDER_MESSAGE);
      assert.equal(calls.length, 1);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  console.log("image generation stability ok");
}

void main().catch((error) => { console.error(error); process.exit(1); });
