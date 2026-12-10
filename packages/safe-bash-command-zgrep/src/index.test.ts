import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

for (const args of [["--version"], ["--v"], ["--ver"], ["-V"], ["-iV"], ["--version", "/missing.gz"], ["--version", "-f", "-"]]) {
  test(`zgrep ${args.join(" ")} reports its implementation without reading input`, async () => {
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createZgrepCommand().execute({
      command: "zgrep", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(),
      stdin: { [Symbol.asyncIterator]() { assert.fail("version must not read stdin"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "zgrep (safe-bash)\n", stderr: "" });
  });
}

for (const args of [["-e", "--version"], ["--", "--version"], ["--version=yes"]]) {
  test(`zgrep ${args.join(" ")} preserves version-like patterns and rejects attached values`, async () => {
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createZgrepCommand().execute({
      command: "zgrep", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource("--version\nother\n"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    if (args[0] === "--version=yes") {
      assert.equal(result.exitCode, 2);
      assert.equal(stdout, "");
      assert.match(stderr, /does not take an argument/u);
    } else assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "--version\n", stderr: "" });
  });
}

for (const maxDecodedBytes of [100, 2]) test(`zgrep reads gzip files with a ${maxDecodedBytes} byte budget`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("hi\n");
  await writeFuseFile(fs, "/a.gz", compressed);
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
  const args = createCommandArguments(["hi", "a.gz"]);
  let stdout = "", stderr = "";
  const result = await createZgrepCommand({ maxDecodedBytes }).execute({
    command: "zgrep", args: args.args, argumentValues: args, fs: fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  if (maxDecodedBytes === 100) {
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "hi\n");
    assert.equal(stderr, "");
  } else {
    assert.equal(result.exitCode, 2, stderr);
    assert.match(stderr, /decompression decoded byte limit exceeded/);
  }
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
});
