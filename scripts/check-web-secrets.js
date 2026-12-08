const fs = require("node:fs");
const path = require("node:path");

const dist = path.resolve(__dirname, "../dist");
const privateNames = [
  "OPENROUTER_API_KEY", "GEMINI_API_KEY", "FINNHUB_API_KEY", "TOKEN_SECRET", "REFRESH_SECRET",
  "EXPO_PUBLIC_OPENROUTER_API_KEY", "EXPO_PUBLIC_GEMINI_API_KEY", "EXPO_PUBLIC_FINNHUB_API_KEY",
];
const patterns = [
  ["OpenRouter key", /sk-or-v1-[a-f0-9]{64}/i],
  ["Google API key", /AIza[A-Za-z0-9_-]{35}/],
  ["private key material", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
];
const values = privateNames.flatMap(name => {
  const value = process.env[name]?.trim();
  return value && value.length >= 16 ? [[name, value]] : [];
});

function inspect(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) inspect(filename);
    if (!entry.isFile() || !/\.(?:js|html|json|css|map|txt)$/i.test(entry.name)) continue;
    const contents = fs.readFileSync(filename, "utf8");
    const detections = patterns.filter(([, pattern]) => pattern.test(contents)).map(([name]) => name);
    for (const [name, value] of values) if (contents.includes(value)) detections.push(name);
    if (detections.length) {
      console.error(`Private credential detected in ${path.relative(dist, filename)} (${[...new Set(detections)].join(", ")}).`);
      process.exitCode = 1;
    }
  }
}
inspect(dist);
if (!process.exitCode) console.log("Web bundle secret scan passed.");
