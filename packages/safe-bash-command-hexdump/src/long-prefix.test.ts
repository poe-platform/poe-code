import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

for (const length of ["l", "le", "len", "leng", "lengt", "length"]) {
  for (const args of [[`--${length}=3`], [`--${length}`, "3"]]) {
    test(`hexdump accepts ${args.join(" ")}`, async () => {
      const result = await run(["-C", ...args], Buffer.from("ABCDEFGH"), { dialect: "util-linux" });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(result.stdout, "hex").toString(), "00000000  41 42 43                                          |ABC|\n00000003\n");
    });
  }
}

test("hd combines unique skip and length prefixes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("ABC"));
  const result = await run(["--sk=1", "--len=2", "/input"], undefined, { dialect: "util-linux" }, { fs }, "hd");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdout, "hex").toString(), "00000001  42 43                                             |BC|\n00000003\n");
});

test("abbreviated length stops and closes stdin at the requested count", async () => {
  let closed = false;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      yield Buffer.from("ABC");
      assert.fail("must not read beyond requested count");
    } finally { closed = true; }
  } };
  const result = await run(["--can", "--len=2"], undefined, { dialect: "util-linux" }, { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdout, "hex").toString(), "00000000  41 42                                             |AB|\n00000002\n");
  assert.equal(closed, true);
});

for (const args of [["--len"], ["--len="], ["--len=-1"], ["--lengthen=2"], ["--one"], ["--two"], ["--for=x"], ["--can=yes"], ["--=2"]]) {
  test(`hexdump rejects invalid prefix ${args.join(" ")}`, async () => {
    const result = await run(args, Buffer.from("ABC"), { dialect: "util-linux" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  });
}
