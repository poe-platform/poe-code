import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

// GNU grep 3.11 binary selection, also used by the gzip grep wrappers.
for (const [name, hex, flags, stdout, stderr, exitCode] of [
  ["NUL before match", "00620a61310a", [], "", "zgrep: data.gz: binary file matches\n", 0],
  ["invalid UTF-8", "ff61310a", [], "", "zgrep: data.gz: binary file matches\n", 0],
  ["binary nonmatch", "ff62310a", [], "", "", 1],
  ["text neighbor", "61310a", [], "a1\n", "", 0],
  ["ignore binary", "00620a61310a", ["-I"], "", "", 1],
  ["count binary", "00620a61310a", ["-c"], "1\n", "", 0],
] as const) test(`zgrep compressed ${name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync(Buffer.from(hex, "hex"));
  await writeFuseFile(fs, "/data.gz", compressed);
  const args = createCommandArguments(["-E", ...flags, "a[0-9]", "data.gz"]);
  let out = "", err = "";
  const result = await createZgrepCommand().execute({
    command: "zgrep", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { out += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { err += Buffer.from(bytes).toString(); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err }, { exitCode, stdout, stderr });
  assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(compressed));
});
