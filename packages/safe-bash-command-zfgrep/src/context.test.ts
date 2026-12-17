import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZfgrepCommand } from "./index.js";

// GNU gzip 1.12 zfgrep / GNU grep 3.11: numeric context retains fixed strings.
for (const [option, pattern, stdout, exitCode] of [
  ["-2", "hit", "before two\nbefore one\nhit\nafter one\nafter two\n", 0],
  ["-C2", "hit", "before two\nbefore one\nhit\nafter one\nafter two\n", 0],
  ["-2", "h.t", "", 1],
] as const) test(`zfgrep ${option} ${pattern} preserves context and fixed-string matching`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("outside before\nbefore two\nbefore one\nhit\nafter one\nafter two\noutside after\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  let output = "", stderr = "";
  const result = await createZfgrepCommand().execute({
    command: "zfgrep", ...createCommandArguments([option, pattern, "/input.gz"]),
    fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout: output, stderr }, { exitCode, stdout, stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
