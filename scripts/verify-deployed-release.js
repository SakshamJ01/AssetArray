const assert = require("node:assert/strict");
const { normalizeCommit, releaseMetadata } = require("../backend/releaseMetadata");
const { entryScripts, sha256 } = require("./releaseAssets");

function parseOrigin(input) {
  const url = new URL(input);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Supply HTTPS origins or a local HTTP fixture origin.");
  }
  return url.origin;
}

async function verifyDeployedRelease(webOrigin, apiOrigin, commit, { stagingPrimaryOrigin } = {}) {
  const expected = normalizeCommit(commit);
  assert.ok(expected, "Expected a complete Git commit SHA.");
  const web = parseOrigin(webOrigin);
  const api = parseOrigin(apiOrigin);
  async function read(origin, pathname) {
    const response = await fetch(new URL(pathname, origin), { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`${pathname} returned HTTP ${response.status}.`);
    return response;
  }
  const [webResult, apiResult, entry] = await Promise.all([read(web, "/release.json"), read(api, "/api/ready"), read(web, "/")]);
  const [manifest, health, htmlBuffer] = await Promise.all([webResult.json(), apiResult.json(), entry.arrayBuffer()]);
  const gateway = stagingPrimaryOrigin ? { webOrigin: web, apiOrigin: parseOrigin(stagingPrimaryOrigin) } : null;
  if (gateway) {
    const advertised = manifest.web?.stagingGateway;
    assert.ok(advertised?.webOrigin === gateway.webOrigin && advertised?.apiOrigin === gateway.apiOrigin,
      "The web build is not pinned to the requested staging gateway.");
  }
  assert.ok(health.ready === true && health.authRequired === true && health.db === "connected" && health.transactionalWrites === true,
    "The backend must enforce authentication and have a live transaction-capable database.");
  const contract = releaseMetadata({}, () => null);
  for (const [description, release] of [["Web", manifest], ["Backend", health.release]]) {
    assert.equal(release?.commit, expected, `${description} revision differs from the expected commit.`);
    assert.notEqual(release.dirty, true, `${description} was built from a modified worktree.`);
    for (const key of ["manifestVersion", "version"]) {
      assert.equal(release[key], contract[key], `${description} release contract differs at ${key}.`);
    }
    for (const key of ["schemas", "features"]) {
      assert.deepEqual({ ...release[key] }, { ...contract[key] }, `${description} release contract differs at ${key}.`);
    }
  }
  const html = Buffer.from(htmlBuffer);
  assert.equal(sha256(html), manifest.web?.entryHtmlSha256, "Served HTML does not match the release manifest.");
  const scripts = entryScripts(html.toString("utf8"));
  assert.ok(scripts.length, "The served HTML has no local entry script.");
  assert.deepEqual(scripts, Array.from(manifest.web.entryScripts, asset => asset.url), "Entry script paths differ from the manifest.");
  const servedEntries = await Promise.all(manifest.web.entryScripts.map(async asset => {
    const bytes = Buffer.from(await (await read(web, asset.url)).arrayBuffer());
    assert.equal(sha256(bytes), asset.sha256, `Served entry script does not match: ${asset.url}`);
    return bytes;
  }));
  if (gateway) {
    assert.ok(Object.values(gateway).every(origin => servedEntries.some(entry => entry.includes(origin))),
      "The requested staging origins are missing from the served entry scripts.");
  }
  return { commit: expected, version: health.release.version, entryScripts: scripts.length };
}

if (require.main === module) {
  verifyDeployedRelease(...process.argv.slice(2)).then(result => {
    console.log(`Verified web build and ready backend for ${result.commit} (v${result.version}).`);
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { verifyDeployedRelease, parseOrigin };
