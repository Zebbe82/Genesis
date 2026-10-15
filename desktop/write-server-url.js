const fs = require("node:fs");
const path = require("node:path");

const raw = process.env.LOTTO_SERVER_URL?.trim() ?? "";
let parsed;
try {
  parsed = new URL(raw);
} catch {
  console.error("Set LOTTO_SERVER_URL to the http(s) address of the Lotto server.");
  process.exit(1);
}

if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
  console.error("LOTTO_SERVER_URL must start with http:// or https://");
  process.exit(1);
}
if (parsed.username || parsed.password) {
  console.error("LOTTO_SERVER_URL must be a server address, not a credential.");
  process.exit(1);
}

const file = path.join(__dirname, "server-url.json");
fs.writeFileSync(file, JSON.stringify({ url: parsed.origin + parsed.pathname.replace(/\/$/, "") + parsed.search }));
console.log("Wrote desktop server address.");
