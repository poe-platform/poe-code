import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type ByteSource } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

// GNU diffutils 3.12, Darwin C locale: overflowing nonregular skips fail
// before reading, while regular inputs become EOF regardless of seek support.
for (const skip of ["9223372036854775808", "1Y"]) {
  for (const limit of [[], ["-n0"]]) {
    test(`overflowing stdin skip ${skip} ${limit.join(" ")} rejects before producer acquisition`, async () => {
      const memory = createMemoryFuseFileSystem();
      await writeFuseFile(memory, "/left", new Uint8Array());
      let references = 0, opens = 0, releases = 0, acquisitions = 0, reads = 0;
      const fs = { ...memory,
        async lookup(...args: Parameters<typeof memory.lookup>) { const entry = await memory.lookup(...args); references++; return entry; },
        async forget(...args: Parameters<typeof memory.forget>) { references -= args[1]; return memory.forget(...args); },
        async open(...args: Parameters<typeof memory.open>) { opens++; return memory.open(...args); },
        async release(...args: Parameters<typeof memory.release>) { releases++; return memory.release(...args); },
        async read(): Promise<never> { assert.fail("overflow must be checked before either operand is read"); },
      };
      const stdin: ByteSource = { [Symbol.asyncIterator]() {
        acquisitions++;
        return { async next() { reads++; return { done: true, value: undefined }; } };
      } };
      try {
        assert.deepEqual(await run([...limit, `-i0:${skip}`, "left", "-"], undefined, undefined, { fs, stdin }), {
          exitCode: 2, stdout: "", stderr: "cmp: -: Value too large to be stored in data type\n",
        });
        assert.equal(acquisitions, 0);
        assert.equal(reads, 0);
        assert.equal(opens, 1);
        assert.equal(releases, opens);
        assert.equal(references, 0);
      } finally { await memory.destroy(); }
    });
  }
}

test("overflowing retained regular skips are EOF even without seek support", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/left", Buffer.from("left"));
  await writeFuseFile(memory, "/right", Buffer.from("right"));
  let references = 0, opens = 0, releases = 0;
  const fs = { ...memory,
    async lookup(...args: Parameters<typeof memory.lookup>) { const entry = await memory.lookup(...args); references++; return entry; },
    async forget(...args: Parameters<typeof memory.forget>) { references -= args[1]; return memory.forget(...args); },
    async open(...args: Parameters<typeof memory.open>) { opens++; return memory.open(...args); },
    async release(...args: Parameters<typeof memory.release>) { releases++; return memory.release(...args); },
    async fileInfo() { return { seekable: false }; },
    async read(): Promise<never> { throw new FsError("EIO"); },
  };
  try {
    assert.deepEqual(await run(["-i1Y", "left", "right"], undefined, undefined, { fs }), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(opens, 2);
    assert.equal(releases, opens);
    assert.equal(references, 0);
  } finally { await memory.destroy(); }
});

test("overflowing regular stdin skips neither seek nor acquire its reader", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/left", new Uint8Array());
  const entry = await resolveFusePath(memory, "/left");
  const stat = entry.attr;
  await entry.forget();
  try {
    for (const seekable of [false, true]) {
      assert.deepEqual(await run(["-i0:1Y", "left", "-"], undefined, undefined, { fs: memory,
        stdin: { [Symbol.asyncIterator](): never { assert.fail("must not acquire stdin"); } },
        stdinInput: { stat, position: 0,
          async read(): Promise<never> { assert.fail("overflowed regular input must not read"); },
          ...(seekable ? { async seek(): Promise<never> { assert.fail("overflowed regular input must not seek"); } } : {}),
        },
      }), { exitCode: 0, stdout: "", stderr: "" });
    }
  } finally { await memory.destroy(); }
});

test("INTMAX_MAX remains a valid discard count and stops at finite stdin EOF", async () => {
  let acquisitions = 0, reads = 0;
  const stdin: ByteSource = { [Symbol.asyncIterator]() {
    acquisitions++;
    return { async next() { reads++; return { done: true, value: undefined }; } };
  } };
  assert.deepEqual(await run(["-i0:9223372036854775807", "left", "-"], new Uint8Array(), undefined, { stdin }), {
    exitCode: 0, stdout: "", stderr: "",
  });
  assert.equal(acquisitions, 1);
  assert.equal(reads, 1);
});

test("overflow preserves duplicate stdin and same-inode shortcuts", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/left", new Uint8Array());
  await linkFusePath(memory, "/left", "/alias");
  const fs = { ...memory,
    async getattr(...args: Parameters<typeof memory.getattr>) { return { ...await memory.getattr(...args), type: "character" as const }; },
    async read(): Promise<never> { assert.fail("identity shortcut must not read"); },
  };
  const stdin: ByteSource = { [Symbol.asyncIterator](): never { assert.fail("duplicate stdin must not be acquired"); } };
  try {
    for (const args of [["-i1Y:0", "-", "-"], ["-i1Y", "left", "left"], ["-i1Y", "left", "alias"]]) {
      assert.deepEqual(await run(args, undefined, undefined, { fs, stdin }), { exitCode: 0, stdout: "", stderr: "" });
    }
    assert.deepEqual(await run(["-s", "-i1Y:0", "left", "alias"], undefined, undefined, { fs, stdin }), {
      exitCode: 2, stdout: "", stderr: "cmp: left: Value too large to be stored in data type\n",
    });
  } finally { await memory.destroy(); }
});
