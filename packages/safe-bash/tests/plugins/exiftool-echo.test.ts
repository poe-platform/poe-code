import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool keeps echo streams and status in direct and substituted commands", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const invocation = "exiftool -echo before -echo2 diagnostic -echo3 'done=${status}' -echo4 'status=${status}' -s3 -Title a.png";
  for (const script of [invocation, 'value=$(' + invocation + '); exiftool -p "$value" a.png']) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "before\nHello\ndone=0\n");
    assert.equal(result.stderr, "diagnostic\nstatus=0\n");
  }
  const failure = await shell.exec("exiftool -echo3 'status=${status}' missing.png");
  assert.equal(failure.exitCode, 1);
  assert.equal(failure.stdout, "status=1\n");
  assert.ok(failure.stderr.includes("File not found - missing.png"), failure.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.png")), png);
});
