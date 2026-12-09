import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, type ByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { run } from "./test-helpers.js";
import { createCmpCommand } from "./index.js";

test("GNU comparison blocks are independent of retained producer fragments", async () => {
  for (const chunkSize of [1, 3, 11, 65536]) {
    for (const [differentAt, count, exitCode] of [[0, 9, 0], [3, 9, 0], [4, 9, 0], [8, 9, 1], [0, 8, 0], [7, 8, 0], [4, 7, 1], [0, 3, 1]]) {
      const left = Buffer.alloc(9, 97), right = Buffer.from(left);
      right[differentAt!] = 98;
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/left", left);
      await writeFuseFile(fs, "/right", right);
      const core=fs, reusable=Buffer.alloc(chunkSize);
      const observed={...core,async read(...args:Parameters<typeof core.read>){
        const bytes=await core.read(args[0],args[1],args[2],Math.min(args[3],chunkSize),args[4]);
        reusable.fill(255);reusable.set(bytes);return reusable.subarray(0,bytes.length);
      }};
      const result = await run(["-ln" + count, "left", "right"], left, right, { fs: observed }, { comparisonBlockBytes: 4 });
      assert.equal(result.exitCode, exitCode, JSON.stringify({ chunkSize, differentAt, count }));
      assert.equal(result.stdout, `${differentAt! + 1} 141 142\n`);
      assert.equal(result.stderr, "");
    }
  }
});

test("a full final block performs a zero-byte count iteration; a partial block does not", async () => {
  for (const [length, count, differentAt, expected] of [
    [65535, 65535, 0, 1], [65536, 65536, 65535, 0], [65537, 65537, 0, 0],
    [65537, 65537, 65536, 1], [65537, 65535, 0, 1], [131072, 131072, 131071, 0],
  ]) {
    const left = Buffer.alloc(length!, 97), right = Buffer.from(left);
    right[differentAt!] = 98;
    const result = await run(["-ln" + count, "left", "right"], left, right);
    assert.equal(result.exitCode, expected, JSON.stringify({ length, count, differentAt }));
    assert.equal(result.stdout, `${String(differentAt! + 1).padStart(String(count).length)} 141 142\n`);
  }
});

test("full-block read errors precede an already visible leading difference", async () => {
  for (const args of [["left", "-"], ["-s", "left", "-"], ["-l", "left", "-"]]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", Buffer.from("aa"));
    const core=fs;
    const observed={...core,async read(...args:Parameters<typeof core.read>){
      if(args[2]>0n)throw new FsError("EIO");return core.read(args[0],args[1],args[2],1,args[4]);
    }};
    let stdinReads = 0;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { stdinReads++; throw new Error("left block must finish first"); } };
    assert.deepEqual(await run(args, undefined, Buffer.from("bb"), { fs:observed, stdin }), {
      exitCode: 2, stdout: "", stderr: "cmp: left: Input/output error\n",
    });
    assert.equal(stdinReads, 0);
  }
});

test("previous verbose output survives a read failure in a later block", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("aaaaaa"));
  await writeFuseFile(fs, "/right", Buffer.from("baaaaa"));
  const core=fs;
  const observed={...core,async read(...args:Parameters<typeof core.read>){
    if(args[2]>=4n)throw new FsError("EIO");return core.read(args[0],args[1],args[2],Math.min(args[3],4),args[4]);
  }};
  assert.deepEqual(await run(["-l", "left", "right"], undefined, undefined, { fs:observed }, { comparisonBlockBytes: 4 }), {
    exitCode: 2, stdout: "1 141 142\n", stderr: "cmp: left: Input/output error\n",
  });
});

test("comparison profile size is validated independently of producer chunk limits", async () => {
  for (const value of [0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createCmpCommand({ comparisonBlockBytes: value }), /comparisonBlockBytes/);
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("aaaaa"));
  await writeFuseFile(fs, "/right", Buffer.from("baaaa"));
  const result = await run(["-l", "left", "right"], undefined, undefined, { fs:fs }, {
    comparisonBlockBytes: 4, limits: { maxChunkBytes: 1 },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1 141 142\n");
});
