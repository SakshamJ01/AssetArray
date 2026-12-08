const { execFileSync } = require("node:child_process");
const { version } = require("./package.json");
const contract = require("./releaseContract.json");

function normalizeCommit(value) {
  return typeof value === "string" && /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null;
}

function checkout(run = execFileSync) {
  const git = args => run("git", args, { cwd: __dirname, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const commit = normalizeCommit(git(["rev-parse", "HEAD"]));
    if (!commit) return null;
    const dirty = git(["status", "--porcelain", "--untracked-files=normal"]).split("\n")
      .some(line => line && !line.startsWith("?? .codex-attachments/"));
    return { commit, dirty };
  } catch {
    return null;
  }
}

function releaseMetadata(env = process.env, readCheckout = checkout) {
  const tree = readCheckout();
  const supplied = env.ASSETARRAY_RELEASE_COMMIT ?? env.RENDER_GIT_COMMIT ?? env.GITHUB_SHA;
  const providerCommit = normalizeCommit(supplied);
  const revisionInvalid = supplied !== undefined && (!providerCommit || (tree && tree.commit !== providerCommit));
  return {
    manifestVersion: contract.manifestVersion,
    version,
    commit: revisionInvalid ? null : providerCommit ?? tree?.commit ?? null,
    dirty: tree?.dirty ?? null,
    schemas: contract.schemas,
    features: contract.features,
  };
}

module.exports = { normalizeCommit, releaseMetadata };
