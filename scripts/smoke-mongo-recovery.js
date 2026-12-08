const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function mongoTool(tool, address, args, stdio, container) {
  const command = container ? "docker" : tool;
  const toolAddress = container ? "127.0.0.1:27017" : address;
  const connection = ["--uri", `mongodb://${toolAddress}/?directConnection=true`];
  const commandArgs = [...(container ? ["exec", "-i", container, tool] : []), ...connection, ...args];
  const result = spawnSync(command, commandArgs, { stdio, timeout: 45_000, windowsHide: true, encoding: "utf8" });
  if (result.error) throw new Error(`${tool} could not run: ${result.error.message}`);
  assert.equal(result.status, 0, `${tool} failed: ${result.stderr ?? "no exit status"}`);
}

async function restoreSmokeSnapshot({ source, recovered, address, container, afterSnapshot }) {
  assert.match(address, /^127\.0\.0\.1:\d{1,5}$/);
  assert.match(source.databaseName, /^assetarray_release_[a-f0-9]{32}$/);
  assert.equal(recovered.databaseName, source.databaseName + "_recovered");
  assert.deepEqual(await recovered.listCollections().toArray(), [], "The recovery database must be fresh.");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assetarray-smoke-recovery-"));
  const archive = path.join(tmp, "db.archive.gz");
  const namespace = source.databaseName + ".*";
  try {
    const output = fs.openSync(archive, "wx", 0o600);
    try {
      mongoTool("mongodump", address, ["--db", source.databaseName, "--archive", "--gzip"], ["ignore", output, "pipe"], container);
    } finally {
      fs.closeSync(output);
    }
    assert.ok(fs.statSync(archive).size > 0, "The backup archive is empty.");
    await afterSnapshot();
    const input = fs.openSync(archive, "r");
    try {
      mongoTool("mongorestore", address, [
        "--archive", "--gzip", "--stopOnError", "--nsInclude", namespace,
        "--nsFrom", namespace, "--nsTo", recovered.databaseName + ".*",
      ], [input, "ignore", "pipe"], container);
    } finally {
      fs.closeSync(input);
    }
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmdirSync(tmp);
  }
}

module.exports = { restoreSmokeSnapshot };
