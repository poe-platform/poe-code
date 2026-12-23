import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from 'poe-code/safe-fs';
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as config from "poe-code/config";
import { FsError } from "poe-code/safe-fs";
import { FsError as PublicFsError } from "@poe-platform/safe-fs/core";

assert.equal(typeof config.createConfigStore, "function");
assert.equal(typeof config.defineScope, "function");
assert.equal("compileConfigSchemaFromEntrypoints" in config, false);
assert.equal("compileConfigSchemaFromSourceTexts" in config, false);
assert.equal(PublicFsError, FsError);
const require = createRequire(import.meta.resolve("poe-code"));
const { createRgCommand } = await import(pathToFileURL(require.resolve("#poe-code-search")).href);
const fs = createMemoryFuseFileSystem();
const cleanup = [];
await writeFuseFile(fs, "/input", new TextEncoder().encode("hello"));
try {
  let searchOutput = "";
  let searchError = "";
  const result = await createRgCommand().execute({
    command: "rg", args: ["-n", "--", "hello", "input"], cwd: "/", fs, env: {},
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { searchOutput += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { searchError += new TextDecoder().decode(bytes); } },
    registerCleanup: callback => cleanup.push(callback)
  });
  assert.equal(result.exitCode, 0, searchError);
  assert.equal(searchOutput, "1:hello\n");
  assert.equal(searchError, "");
  await writeFuseFile(fs, "/copy", await readFuseFile(fs, "/input"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/copy")), "hello");
  await assert.rejects(readFuseFile(fs, "/missing"), error => error instanceof FsError && error.code === "ENOENT" && error.errno < 0);
} finally {
  for (const dispose of cleanup.reverse()) await dispose();
  await fs.destroy();
}
console.log("Direct packed filesystem smoke passed");
