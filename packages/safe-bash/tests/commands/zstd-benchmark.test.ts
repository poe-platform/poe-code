import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { zstdCommands } from "../../src/commands/zstd/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published zstd redirects benchmark reports and keeps errors diagnostic", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zstdCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("frame 1\nframe 2\n".repeat(16));
  await writeFuseFile(fs, "/data.txt", input);
  const result = await shell.exec("zstd -b3 -e5 -i0 /data.txt > /results 2> /diagnostics");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal((await readFuseFile(fs, "/diagnostics")).length, 0);
  const reports = Buffer.from(await readFuseFile(fs, "/results")).toString().trimEnd().split("\n");
  assert.deepEqual(reports.map(line => line.split("#")[0]), ["3", "4", "5"]);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data.txt")), input);

  const missing = await shell.exec("zstd -b3 -i0 /missing > /results 2> /diagnostics");
  assert.notEqual(missing.exitCode, 0);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
  assert.equal((await readFuseFile(fs, "/results")).length, 0);
  assert.ok(Buffer.from(await readFuseFile(fs, "/diagnostics")).toString().includes("/missing"));
});
