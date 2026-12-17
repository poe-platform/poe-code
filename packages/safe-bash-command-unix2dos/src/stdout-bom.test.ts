import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createUnix2dosCommand } from "./index.js";

test("the pinned unix2dos engine requires -r to remove BOMs when concatenating files", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a", Buffer.from("\ufeffa"));
  await writeFuseFile(fs, "/b", Buffer.from("\ufeffb\n"));
  // Same bytes and status as upstream unix2dos 7.5.1 and 7.5.8.
  for (const [options, expected] of [
    [[], "\ufeffa\r\n\ufeffb\r\n"],
    [["-r"], "a\r\nb\r\n"],
  ] as const) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createUnix2dosCommand().execute({
      command: "unix2dos", args: ["-q", "-e", "-O", ...options, "a", "b"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() }, {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), Buffer.from("\ufeffa"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), Buffer.from("\ufeffb\n"));
});
