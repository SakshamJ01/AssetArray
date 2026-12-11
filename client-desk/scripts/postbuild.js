import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

if (!fs.existsSync(distDir)) {
  console.error(`postbuild: dist/ not found at ${distDir}. Run vite build first.`);
  process.exit(1);
}

const sha256 = (content) => createHash("sha256").update(content).digest("hex");

function readGitMetadata() {
  try {
    const git = (args) =>
      execFileSync("git", args, {
        cwd: rootDir,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const commit = git(["rev-parse", "HEAD"]);
    const status = git(["status", "--porcelain", "--untracked-files=normal"]);
    const dirty = status
      .split("\n")
      .some((line) => line && !line.startsWith("?? .codex-attachments/"));
    return { commit, dirty };
  } catch {
    return { commit: null, dirty: null };
  }
}

// 1. Secret / token leakage scan on built artifacts
const secretEnvNames = [
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
  "FINNHUB_API_KEY",
  "TOKEN_SECRET",
  "REFRESH_SECRET",
  "MONGO_URI",
  "MONGODB_URI",
  "VITE_SECRET_KEY",
];
const secretPatterns = [
  ["OpenRouter key", /sk-or-v1-[a-f0-9]{64}/i],
  ["Google API key", /AIza[A-Za-z0-9_-]{35}/],
  ["Private key material", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["MongoDB URI", /mongodb(?:\+srv)?:\/\/[^/\s"']+:[^@\s"']+@/i],
  ["Bearer JWT token", /Bearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];
const envValues = secretEnvNames.flatMap((name) => {
  const val = process.env[name]?.trim();
  return val && val.length >= 16 ? [[name, val]] : [];
});

function scanDir(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanDir(fullPath);
      continue;
    }
    if (!entry.isFile() || !/\.(?:js|html|json|css|map|txt|webmanifest)$/i.test(entry.name)) {
      continue;
    }
    const content = fs.readFileSync(fullPath, "utf8");
    const hits = secretPatterns
      .filter(([, regex]) => regex.test(content))
      .map(([label]) => label);
    for (const [name, val] of envValues) {
      if (content.includes(val)) hits.push(name);
    }
    if (hits.length > 0) {
      console.error(
        `Secret scan failed in ${path.relative(distDir, fullPath)}: ${[...new Set(hits)].join(", ")}`
      );
      process.exitCode = 1;
    }
  }
}

scanDir(distDir);
if (process.exitCode) {
  process.exit(process.exitCode);
}

// 2. Build release.json manifest
const indexHtmlPath = path.join(distDir, "index.html");
const indexHtml = fs.readFileSync(indexHtmlPath);
const htmlText = indexHtml.toString("utf8");
const scriptMatches = [
  ...htmlText.matchAll(/<script\b[^>]*\ssrc=["'](\/assets\/[A-Za-z0-9_.-]+\.js)["']/g),
].map((m) => m[1]);
const uniqueScripts = [...new Set(scriptMatches)].sort();
if (uniqueScripts.length === 0) {
  console.error("postbuild: no built entry scripts found in dist/index.html.");
  process.exit(1);
}

const entryScripts = uniqueScripts.map((url) => {
  const fileBuf = fs.readFileSync(path.join(distDir, url.slice(1)));
  return { url, sha256: sha256(fileBuf) };
});

const gitMeta = readGitMetadata();
const releaseManifest = {
  app: "assetarray-client-desk",
  manifestVersion: 1,
  version: pkg.version,
  builtAt: new Date().toISOString(),
  commit: process.env.ASSETARRAY_RELEASE_COMMIT || process.env.GITHUB_SHA || gitMeta.commit,
  dirty: gitMeta.dirty,
  apiOrigin: process.env.VITE_API_ORIGIN || null,
  web: {
    entryHtmlSha256: sha256(indexHtml),
    entryScripts,
  },
};

fs.writeFileSync(
  path.join(distDir, "release.json"),
  JSON.stringify(releaseManifest, null, 2) + "\n",
  "utf8"
);

console.log(
  `Client Desk postbuild passed: release.json written (${entryScripts.length} script(s), zero leaked secrets).`
);
