import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

test("file exposes shared text recognition through files and stdin without mutation", async () => {
  const bytes = Buffer.from("fffe000068000000690000000a000000", "hex");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/misleading.bin", bytes);
  const human = await run(["misleading.bin"], {}, { fs });
  assert.equal(human.exitCode, 0); assert.equal(human.stderr, "");
  assert.equal(human.stdout, "misleading.bin: Unicode text, UTF-32, little-endian\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/misleading.bin")), bytes);
  for (const [input, expected] of [
    [bytes, "text/plain; charset=utf-32le"],
    [Buffer.from("888593939640a69699938415", "hex"), "text/plain; charset=ebcdic"],
    [Buffer.from("#include <stdio.h>\nint main(void) { return 0; }\n"), "text/x-c; charset=us-ascii"],
    [Buffer.from('#!/usr/bin/perl\nprint "hello";\n'), "text/x-perl; charset=us-ascii"],
    [Buffer.from("ordinary text\n"), "text/plain; charset=us-ascii"],
    [Buffer.from([0, 1, 2]), "application/octet-stream; charset=binary"],
  ] as const) {
    const mime = await run(["-bi", "-"], {}, { stdin: toByteSource(input) });
    assert.equal(mime.exitCode, 0); assert.equal(mime.stderr, "");
    assert.equal(mime.stdout, `${expected}\n`);
  }
});

test("UTF-32 sniff caps close input without treating a partial code unit as EOF", async () => {
  const prefix = Buffer.from("0000feff000000610001f6", "hex");
  let closed = false;
  const stdin = (async function* () {
    try {
      yield prefix;
      assert.fail("file must not read beyond its sniff cap");
    } finally { closed = true; }
  })();
  const capped = await run(["-bi", "-"], { limits: { maxSniffBytes: prefix.length } }, { stdin });
  assert.equal(capped.exitCode, 0); assert.equal(capped.stderr, "");
  assert.equal(capped.stdout, "text/plain; charset=utf-32be\n");
  assert.equal(closed, true);
  const complete = await run(["-bi", "-"], {}, { stdin: toByteSource(prefix) });
  assert.equal(complete.exitCode, 0); assert.equal(complete.stderr, "");
  assert.equal(complete.stdout, "application/octet-stream; charset=binary\n");
});
