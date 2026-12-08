const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const sha256 = content => createHash("sha256").update(content).digest("hex");

function entryScripts(html) {
  return [...new Set([...html.matchAll(/<script\b[^>]*\ssrc=["'](\/_expo\/static\/js\/web\/[A-Za-z0-9_.-]+\.js)["']/g)]
    .map(match => match[1]))].sort();
}

function buildWebManifest(dist, release) {
  const html = fs.readFileSync(path.join(dist, "index.html"));
  const scripts = entryScripts(html.toString("utf8"));
  if (!scripts.length) throw new Error("No built web entry scripts were found.");
  return {
    ...release,
    web: {
      entryHtmlSha256: sha256(html),
      entryScripts: scripts.map(url => ({ url, sha256: sha256(fs.readFileSync(path.join(dist, url.slice(1)))) })),
    },
  };
}

module.exports = { sha256, entryScripts, buildWebManifest };
