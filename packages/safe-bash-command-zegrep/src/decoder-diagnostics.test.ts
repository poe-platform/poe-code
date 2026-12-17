import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZegrepCommand } from "./index.js";

for (const valid of [false, true]) test(`zegrep -s with ${valid ? "valid" : "truncated"} gzip input`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = valid ? gzipSync("hit\n") : Buffer.from("1f8b0800", "hex");
  await writeFuseFile(fs, "/data.gz", bytes);
  const args = createCommandArguments(["-s", "hit|miss", "data.gz"]);
  let stdout = "", stderr = "";
  const result = await createZegrepCommand().execute({
    command: "zegrep", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, valid ? 0 : 2);
  assert.equal(stdout, valid ? "hit\n" : "");
  if (valid) assert.equal(stderr, "");
  else assert.match(stderr, /unexpected end|truncated/);
  assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(bytes));
});
