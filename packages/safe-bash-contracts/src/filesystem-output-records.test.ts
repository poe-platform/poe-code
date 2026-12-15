import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bindFileOutputBudget } from "./filesystem-output-budget.js";
import { openFileOutput } from "./filesystem-output.js";

for (const flag of ["w", "a"] as const) for (const allowanceKnown of [false, true]) for (const short of [false, true]) {
  test(`record output ${flag} preserves admission and short receipts: known=${allowanceKnown}, short=${short}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const cleanups: (() => void | Promise<void>)[] = [];
    const context = { fs, signal: new AbortController().signal, registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
    const refused = new Error("quota");
    let charged = 0;
    bindFileOutputBudget(context, sink => sink, async (chunk, write) => {
      if (chunk.length > 9 - charged) throw refused;
      charged += chunk.length;
      const count = await write();
      charged -= chunk.length - count;
      return count;
    }, allowanceKnown ? () => 9 - charged : undefined);
    const writes: number[] = [];
    const write = fs.write!.bind(fs), append = fs.append!.bind(fs);
    fs.write = async (ino, fh, offset, bytes, options) => {
      writes.push(bytes.length);
      return write(ino, fh, offset, short ? bytes.subarray(0, 3) : bytes, options);
    };
    fs.append = async (ino, fh, bytes, options) => {
      writes.push(bytes.length);
      return append(ino, fh, short ? bytes.subarray(0, 3) : bytes, options);
    };
    const output = await openFileOutput(context, "/output", { flag });
    try {
      await assert.rejects(output.writeRecords([Buffer.from("one\n"), Buffer.from("two\n"), Buffer.from("tri\n")]), error => error === refused);
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "one\ntwo\n");
      assert.equal(charged, 8);
      assert.deepEqual(writes, allowanceKnown ? short ? [8, 5, 2] : [8] : short ? [4, 1, 4, 1] : [4, 4]);
      await assert.rejects(output.finish(), error => error === refused);
    } finally { for (const cleanup of cleanups) await cleanup(); await fs.destroy(); }
  });
}

for (const flag of ["w", "a"] as const) test(`queued record ${flag} selects allowance when the descriptor runs`, async () => {
  const fs = createMemoryFuseFileSystem();
  const context = { fs, signal: new AbortController().signal, registerCleanup() {} };
  let charged = 0;
  const refused = new Error("quota");
  bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
    if (bytes.length > 8 - charged) throw refused;
    charged += bytes.length;
    return write();
  }, () => 8 - charged);
  const output = await openFileOutput(context, "/output", { flag });
  try {
    const writing = output.writeRecords([Buffer.from("one\n"), Buffer.from("two\n")]);
    charged = 4;
    await assert.rejects(writing, error => error === refused);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "one\n");
  } finally { await output.abort(refused); await fs.destroy(); }
});

test("batched records retain the opened inode and drain cancellation before release", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const started = Promise.withResolvers<void>(), finishWrite = Promise.withResolvers<void>();
  const write = fs.write!.bind(fs), release = fs.release.bind(fs);
  let writing = false, releases = 0;
  const output = await openFileOutput({ fs, signal: controller.signal }, "/output", { flag: "w" });
  await renameFusePath(fs, "/output", "/moved");
  await writeFuseFile(fs, "/output", Buffer.from("replacement"));
  fs.write = async (...args) => {
    writing = true;
    const count = await write(...args);
    started.resolve();
    await finishWrite.promise;
    writing = false;
    return count;
  };
  fs.release = async (...args) => { assert.equal(writing, false); releases++; await release(...args); };
  const pending = assert.rejects(output.writeRecords([Buffer.from("one\n"), Buffer.from("two\n")]), error => error === false);
  try {
    await started.promise;
    controller.abort(false);
    assert.equal(releases, 0);
    finishWrite.resolve();
    await pending;
    await output.abort(false);
    assert.equal(releases, 1);
    assert.equal(Buffer.from(await readFuseFile(fs, "/moved")).toString(), "one\ntwo\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "replacement");
  } finally { finishWrite.resolve(); await fs.destroy(); }
});
