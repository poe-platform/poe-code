import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZmoreCommand } from "./index.js";

for (const maxDecodedBytes of [100, 2]) test(`zmore reads gzip files with a ${maxDecodedBytes} byte budget`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("hi\n");
  await writeFuseFile(fs, "/a.gz", compressed);
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
  const args = createCommandArguments(["a.gz"]);
  let stdout = "", stderr = "";
  const result = await createZmoreCommand({ maxDecodedBytes }).execute({
    command: "zmore", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  if (maxDecodedBytes === 100) {
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "::::::::::::::\na.gz\n::::::::::::::\nhi\n");
    assert.equal(stderr, "");
  } else {
    assert.equal(result.exitCode, 1, stderr);
    assert.match(stderr, /decompression decoded byte limit exceeded/);
  }
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
});
