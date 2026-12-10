import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource, type ByteSource} from "safe-bash-contracts";
import {createZgrepCommand, type ZgrepCommandsOptions} from "./index.js";
import cases from "./pattern-information-cases.json" with {type: "json"};

async function run(args: string[], stdin: ByteSource, options: ZgrepCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/patterns", Buffer.from("[\n"));
  await writeFuseFile(fs, "/--help", Buffer.from("[\n"));
  let stdout = "", stderr = "";
  const result = await createZgrepCommand(options).execute({
    command: "zgrep", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs, stdin,
    signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return {...result, stdout, stderr};
}

// GNU gzip 1.12: stdin patterns are copied before information is printed;
// its cleanup trap returns 2. Regular files defer even invalid regexes to grep.
for (const item of cases) test(`zgrep pattern source order: ${item.args.join(" ")}`, async () => {
  const result = await run(item.args, toByteSource("--help\n[\n"));
  assert.equal(result.exitCode, item.exitCode, result.stderr);
  if (item.expected === "missing" || item.expected === "directory") {
    assert.equal(result.stdout, "");
    assert.match(result.stderr, item.expected === "missing" ? /ENOENT/u : /EISDIR/u);
  } else {
    assert.equal(result.stderr, "");
    if (item.expected === "help") assert.match(result.stdout, /^Usage:/u);
    else assert.equal(result.stdout, item.expected === "version" ? "zgrep (safe-bash)\n" : "--help\n");
  }
});

for (const args of [["--help", "-f-"], ["--version", "-f-"], ["-fpatterns", "--help"]]) {
  test(`zgrep ${args.join(" ")} leaves stdin unread`, async () => {
    const result = await run(args, {[Symbol.asyncIterator]() {assert.fail("must not read stdin");}});
    assert.equal(result.exitCode, 0, result.stderr);
  });
}

for (const information of ["--help", "--version"]) test(`zgrep bounds stdin patterns before ${information}`, async () => {
  let closed = false;
  const stdin = (async function* () {
    try {yield Buffer.from("hit\n"); assert.fail("read beyond budget");}
    finally {closed = true;}
  })();
  const result = await run(["-f-", information], stdin, {maxPatternBytes: 3});
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /limit/u);
  assert.equal(closed, true);
});
