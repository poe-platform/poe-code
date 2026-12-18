import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { helloMember, chunks, run } from "./test-helpers.js";

// GNU gzip 1.14 gzip.c restricts GZIP to performance options and silently
// ignores everything else. XFL records level 1 as 4, level 9 as 2, others as 0.
for (const [value, args, xfl] of [
  [undefined, [], 0],
  ["", [], 0],
  [" \t ", [], 0],
  ["-1", [], 4],
  ["-1", ["-9"], 2],
  ["-9", ["--fast"], 4],
  ["--best", ["-6"], 0],
  ["--fast", [], 4],
  ["--best", [], 2],
  [" \t-9\t -1 ", [], 4],
  ["-191", [], 4],
  ["-1\0 -9", [], 4],
  ["-1 -- -9", [], 4],
  ["-1 --best=invalid --fast=invalid", [], 4],
  ["-1 --suffix -9", [], 4],
  ["-1 --bits -9", [], 4],
  ["-1 -S -9", [], 4],
  ["-1 -b -9", [], 4],
  ["-1 -S9 -b9", [], 4],
  ["-1 --suffix=ignored -9", [], 2],
  ["--unknown -x1 -d9", [], 2],
  ["-1 --best\n", [], 4],
  ["'-9' \"--best\"", [], 0],
] as const) {
  test(`GZIP=${JSON.stringify(value)} with ${JSON.stringify(args)} selects XFL ${xfl}`, async () => {
    const result = await run("gzip", args, toByteSource("hello\n"), {
      env: value === undefined ? {} : { GZIP: value },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout[8], xfl);
  });
}

test("GZIP cannot select operands, modes, help, metadata, or diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/victim", new TextEncoder().encode("keep me"));
  const result = await run("gzip", [], toByteSource("hello\n"), {
    fs, env: { GZIP: "victim -dcfkltvqrnNh -0 --unknown --help --suffix=.bad" },
  });
  const control = await run("gzip", [], toByteSource("hello\n"));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout, control.stdout);
  assert.deepEqual(await readFuseFile(fs, "/victim"), new TextEncoder().encode("keep me"));
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});

for (const command of ["gunzip", "zcat"]) {
  test(`${command} retains its mode with GZIP defaults`, async () => {
    const result = await run(command, [], chunks(helloMember), { env: { GZIP: "-1 -l -t --help ignored" } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), "hello\n");
  });
}
