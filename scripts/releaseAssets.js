const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const sha256 = content => createHash("sha256").update(content).digest("hex");

function entryScripts(html) {
  return [...new Set([...html.matchAll(/<script\b[^>]*\ssrc=["'](\/_expo\/static\/js\/web\/[A-Za-z0-9_.-]+\.js)["']/g)]
    .map(match => match[1]))].sort();
}

function buildWebManifest(dist, release, stagingGateway) {
  const html = fs.readFileSync(path.join(dist, "index.html"));
  const scripts = entryScripts(html.toString("utf8"));
  if (!scripts.length) throw new Error("No built web entry scripts were found.");
  const entries = scripts.map(url => ({ url, content: fs.readFileSync(path.join(dist, url.slice(1))) }));
  if (stagingGateway && !Object.values(stagingGateway).every(origin => entries.some(entry => entry.content.includes(origin)))) {
    throw new Error("The staging origins are missing from the compiled web build.");
  }
  return {
    ...release,
    web: {
      entryHtmlSha256: sha256(html),
      entryScripts: entries.map(({ url, content }) => ({ url, sha256: sha256(content) })),
      ...(stagingGateway ? { stagingGateway } : {}),
    },
  };
}

module.exports = { sha256, entryScripts, buildWebManifest };
