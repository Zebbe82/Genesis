import assert from "node:assert/strict";
import { localApiRejection } from "../src/lib/local-api";

const env = { PORT: "43173", GENESIS_API_TOKEN: "launch-token" };
const call = (init: { method?: string; host?: string; headers?: Record<string, string> } = {}, which = env) =>
  localApiRejection(new Request("http://127.0.0.1:43173/api/jobs", {
    method: init.method ?? "GET",
    headers: { host: init.host ?? "127.0.0.1:43173", ...init.headers },
  }), which)?.status ?? 200;

const cookie = { cookie: "theme=dark; genesis_api=launch-token" };
const json = { "content-type": "application/json; charset=utf-8" };

// The Genesis window: token cookie, JSON writes.
assert.equal(call({ headers: cookie }), 200);
assert.equal(call({ method: "POST", headers: { ...cookie, ...json } }), 200);
// The desktop process: token header.
assert.equal(call({ method: "DELETE", headers: { "x-genesis-api": "launch-token", ...json } }), 200);
assert.equal(call({ host: "localhost:43173", headers: cookie }), 200);

// No token or a wrong one: another page on this computer.
assert.equal(call(), 403);
assert.equal(call({ headers: { cookie: "genesis_api=launch-tokeX" } }), 403);
assert.equal(call({ method: "POST", headers: json }), 403);
// DNS rebinding or another port.
assert.equal(call({ host: "evil.example:43173", headers: cookie }), 403);
assert.equal(call({ host: "127.0.0.1:43174", headers: cookie }), 403);
assert.equal(call({ host: "127.0.0.1", headers: cookie }), 403);
// Form posts and bodyless no-cors fetches.
assert.equal(call({ method: "POST", headers: cookie }), 415);
assert.equal(call({ method: "POST", headers: { ...cookie, "content-type": "application/x-www-form-urlencoded" } }), 415);
assert.equal(call({ method: "POST", headers: { ...cookie, "content-type": "text/plain" } }), 415);

// `npm run dev` without the desktop shell: no token, but Host and JSON still apply.
assert.equal(call({}, { PORT: "4317", GENESIS_API_TOKEN: undefined } as never), 403);
assert.equal(call({ host: "127.0.0.1:4317" }, {} as never), 200);
assert.equal(call({ host: "attacker.test:4317" }, {} as never), 403);
assert.equal(call({ host: "127.0.0.1:4317", method: "POST" }, {} as never), 415);

console.log("local api guard ok");
