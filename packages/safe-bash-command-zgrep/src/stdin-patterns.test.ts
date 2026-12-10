import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource, type ByteSource } from "safe-bash-contracts";
import { createZgrepCommand, type ZgrepCommandsOptions } from "./index.js";

async function run(args: string[], stdin: string | ByteSource, options: ZgrepCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.gz", gzipSync("hit\nmiss\n"));
  await writeFuseFile(fs, "/b.gz", gzipSync("miss\nhit again\n"));
  await writeFuseFile(fs, "/patterns", Buffer.from("miss\n"));
  let stdout = "", stderr = "";
  const result = await createZgrepCommand(options).execute({
    command: "zgrep", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: typeof stdin === "string" ? toByteSource(stdin) : stdin,
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a.gz", "b.gz", "patterns"]);
  return { ...result, stdout, stderr };
}

for (const flags of [["-f", "-"], ["-f-"], ["-nf-"], ["--file=-"], ["--file", "-"]]) {
  test(`zgrep ${flags.join(" ")} reads patterns from original stdin`, async () => {
    assert.deepEqual(await run([...flags, "/a.gz"], "hit\n"), {
      exitCode: 0, stdout: flags[0] === "-nf-" ? "1:hit\n" : "hit\n", stderr: "",
    });
  });
}

test("zgrep reuses stdin patterns across search files", async () => {
  assert.deepEqual(await run(["-f", "-", "/a.gz", "/b.gz"], "hit\n"), {
    exitCode: 0, stdout: "/a.gz:hit\n/b.gz:hit again\n", stderr: "",
  });
});

test("zgrep preserves empty pattern files and empty pattern lines", async () => {
  assert.deepEqual(await run(["-f-", "/a.gz"], ""), { exitCode: 1, stdout: "", stderr: "" });
  assert.deepEqual(await run(["-vf-", "/a.gz"], ""), { exitCode: 0, stdout: "hit\nmiss\n", stderr: "" });
  assert.deepEqual(await run(["-f-", "/a.gz"], "\n"), { exitCode: 0, stdout: "hit\nmiss\n", stderr: "" });
});

test("zgrep consumes pattern stdin once, including repeated options and search stdin", async () => {
  assert.deepEqual(await run(["-f-", "--file=-", "/a.gz"], "hit\n", {maxPatterns: 1}), {
    exitCode: 0, stdout: "hit\n", stderr: "",
  });
  assert.deepEqual(await run(["-f-", "-"], "hit\n"), { exitCode: 1, stdout: "", stderr: "" });
  assert.deepEqual(await run(["-f-", "-f", "/patterns", "/a.gz"], "hit\n"), {
    exitCode: 0, stdout: "hit\nmiss\n", stderr: "",
  });
});

test("zgrep bounds stdin pattern collection", async () => {
  let closed = false;
  const stdin = (async function* () {
    try { yield Buffer.from("hit\n"); throw new Error("read past pattern budget"); }
    finally { closed = true; }
  })();
  const result = await run(["-f-", "/a.gz"], stdin, {maxPatternBytes: 3});
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /limit/u);
  assert.equal(closed, true);
});
