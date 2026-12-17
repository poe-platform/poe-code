import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZegrepCommand } from "./index.js";

// GNU zegrep (gzip 1.12): context shorthand and bare color preserve the ERE pattern.
for (const [pattern, stdout, exitCode] of [
  ["hit|HIT", "before\nhit\nafter\nHIT\n", 0],
  ["missing|absent", "", 1],
] as const) test(`zegrep normalizes options before selecting ${pattern}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("before\nhit\nafter\nHIT\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  let output = "", stderr = "";
  const result = await createZegrepCommand().execute({
    command: "zegrep", ...createCommandArguments(["-1", "--color", pattern, "/input.gz"]),
    fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout: output, stderr }, { exitCode, stdout, stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
