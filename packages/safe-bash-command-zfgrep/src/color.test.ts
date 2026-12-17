import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZfgrepCommand } from "./index.js";

// GNU gzip 1.12 zfgrep / GNU grep 3.11; auto is plain for non-terminal output.
for (const [args, expected, exitCode] of [
  [["--color=always", "a.b"], "\x1b[01;31m\x1b[Ka.b\x1b[m\x1b[K\n", 0],
  [["--colour=always", "a.b"], "\x1b[01;31m\x1b[Ka.b\x1b[m\x1b[K\n", 0],
  [["--color", "a.b"], "a.b\n", 0],
  [["--colour", "a.b"], "a.b\n", 0],
  [["--color=never", "a.b"], "a.b\n", 0],
  [["--color=always", "missing"], "", 1],
  [["-e", "--color"], "", 1],
] as const) test(`zfgrep color: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("a.b\naxb\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  const carrier = createCommandArguments([...args, "/input.gz"]);
  let stdout = "", stderr = "";
  const result = await createZfgrepCommand().execute({
    command: "zfgrep", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode, stdout: expected, stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
