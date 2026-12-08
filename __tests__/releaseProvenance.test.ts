const { releaseMetadata } = require("../backend/releaseMetadata");
const { verifyDeployedRelease } = require("../scripts/verify-deployed-release");
const { sha256 } = require("../scripts/releaseAssets");

const commit = "a".repeat(40);
const web = "http://127.0.0.1:4011";
const api = "http://127.0.0.1:4012";
const assetUrl = "/_expo/static/js/web/AppEntry-abcdef.js";
const html = `<!doctype html><script src="${assetUrl}"></script>`;
const js = 'console.log("fixture");';

afterEach(() => jest.restoreAllMocks());

test("release metadata rejects invalid and mismatched provider revisions", () => {
  const checkout = () => ({ commit, dirty: true });
  expect(releaseMetadata({}, checkout)).toMatchObject({ commit, dirty: true });
  expect(releaseMetadata({ GITHUB_SHA: "b".repeat(40) }, checkout).commit).toBeNull();
  expect(releaseMetadata({ ASSETARRAY_RELEASE_COMMIT: "not-a-sha" }, () => null).commit).toBeNull();
});

function fakeRelease(options: {
  script?: string; advertisedScript?: string; html?: string; backendCommit?: string; ready?: boolean;
  stagingGateway?: { webOrigin: string; apiOrigin: string };
} = {}) {
  const release = releaseMetadata({ ASSETARRAY_RELEASE_COMMIT: commit }, () => null);
  const manifest = { ...release, web: {
    entryHtmlSha256: sha256(html), entryScripts: [{ url: assetUrl, sha256: sha256(options.advertisedScript ?? js) }],
    stagingGateway: options.stagingGateway,
  } };
  const docs = new Map<string, Response>([
    [web + "/", new Response(options.html ?? html)],
    [web + "/release.json", new Response(JSON.stringify(manifest))],
    [web + assetUrl, new Response(options.script ?? js)],
    [api + "/api/ready", new Response(JSON.stringify({
      release: { ...release, commit: options.backendCommit ?? commit },
      ready: options.ready ?? true, authRequired: true, db: "connected", transactionalWrites: true,
    }))],
  ]);
  jest.spyOn(global, "fetch").mockImplementation(async url => {
    const response = docs.get(String(url));
    if (!response) throw new Error("Unexpected URL");
    return response;
  });
}

test("deployed verification checks revisions, actual served bytes, and database readiness", async () => {
  fakeRelease();
  await expect(verifyDeployedRelease(web, api, commit)).resolves.toMatchObject({ commit, entryScripts: 1 });
  fakeRelease({ backendCommit: "b".repeat(40) });
  await expect(verifyDeployedRelease(web, api, commit)).rejects.toThrow("Backend revision differs");
  fakeRelease({ html: html + "<!-- stale -->" });
  await expect(verifyDeployedRelease(web, api, commit)).rejects.toThrow("Served HTML does not match");
  fakeRelease({ script: js + "/* stale */" });
  await expect(verifyDeployedRelease(web, api, commit)).rejects.toThrow("Served entry script does not match");
  fakeRelease({ ready: false });
  await expect(verifyDeployedRelease(web, api, commit)).rejects.toThrow("transaction-capable database");
});

test("hosted staging verification requires the intended gateway in both the manifest and the compiled entry", async () => {
  const expected = { stagingPrimaryOrigin: api };
  fakeRelease();
  await expect(verifyDeployedRelease(web, api, commit, expected)).rejects.toThrow(/not pinned/);
  const stagingGateway = { webOrigin: web, apiOrigin: api };
  fakeRelease({ stagingGateway });
  await expect(verifyDeployedRelease(web, api, commit, expected)).rejects.toThrow(/missing from the served entry scripts/);
  const stagedEntry = JSON.stringify(stagingGateway);
  fakeRelease({ stagingGateway, script: stagedEntry, advertisedScript: stagedEntry });
  await expect(verifyDeployedRelease(web, api, commit, expected)).resolves.toMatchObject({ commit });
});
