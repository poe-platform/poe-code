import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bzip2 reads symlinks for stdout and integrity tests", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = "linked bzip2 input\n";
  await writeFuseFile(fs, "/plain", new TextEncoder().encode(input));
  await symlinkFusePath(fs, "plain", "/link");
  const shell = new Shell({ fs }).use(bzip2Commands());
  t.after(() => shell.dispose());
  const encoded = await shell.exec("bzip2 -c /plain > /encoded");
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  const before = await readFuseFile(fs, "/encoded");
  await symlinkFusePath(fs, "encoded", "/packed");
  for (const command of ["bzcat /packed", "bzip2 -dc /packed", "bzip2 -c /link | bzcat"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, input);
    assert.equal(result.stderr, "");
  }
  const checked = await shell.exec("bzip2 -t /packed");
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(checked.stdout, "");
  assert.equal(checked.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/encoded"), before);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/plain")), input);
  assert.equal(await readlinkFusePath(fs, "/link"), "plain");
  assert.equal(await readlinkFusePath(fs, "/packed"), "encoded");
});
