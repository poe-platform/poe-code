import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createUnix2dosCommand } from "./index.js";

test("unix2dos follows symlinks through its published engine", async context => {
  const fs = createMemoryFuseFileSystem();
  context.after(() => fs.destroy());
  await writeFuseFile(fs, "/target", Buffer.from("a\n"));
  await symlinkFusePath(fs, "target", "/link");
  const result = await createUnix2dosCommand().execute({
    command: "unix2dos", args: ["-q", "--follow-symlink", "link"], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
  assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), "a\r\n");
});
