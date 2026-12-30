import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bindFileOutputBudget, openFileOutput } from "./filesystem-output.js";

const bytes = (text: string) => new TextEncoder().encode(text);

test("enabling append preserves the cursor until a write and survives later seeks", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const output = await openFileOutput({ fs, signal: new AbortController().signal }, "/output", { flag: "w" });
  await output.sink.write(bytes("abcdefgh"));
  await output.seek(2n);
  output.enableAppend();
  assert.equal(output.position, 2n);
  await output.sink.write(bytes("XY"));
  assert.equal(output.position, 10n);
  await output.seek(0n);
  await output.sink.write(bytes("Z"));
  assert.equal(output.position, 11n);
  await output.finish();
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abcdefghXYZ"));
  assert.throws(() => output.enableAppend(), { code: "EBADF" });
});

test("retained output seeks without overwriting or charging the skipped prefix", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const context = { fs, signal: new AbortController().signal, registerCleanup: (cleanup: () => void | Promise<void>) => { t.after(cleanup); } };
  let charged = 0;
  bindFileOutputBudget(context, sink => sink, async (chunk, write) => { charged += chunk.length; return write(); });
  const output = await openFileOutput(context, "/output", { flag: "w" });
  await output.sink.write(bytes("abcdefgh"));
  await output.seek(2n);
  assert.equal(output.position, 2n);
  await output.sink.write(bytes("XY"));
  assert.equal(output.position, 4n);
  await output.seek(10n);
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abXYefgh"));
  await output.sink.write(bytes("Z"));
  assert.equal(charged, 11);
  await output.finish();
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abXYefgh\0\0Z"));
  await assert.rejects(output.seek(0n), { code: "EBADF" });
});

test("retained output orders a seek between queued writes and keeps append writes at EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const context = { fs, signal: new AbortController().signal };
  for (const flag of ["w", "a"] as const) {
    const output = await openFileOutput(context, `/${flag}`, { flag });
    const first = output.sink.write(bytes("abcd"));
    const seek = output.seek(1n);
    const second = output.sink.write(bytes("X"));
    await Promise.all([first, seek, second]);
    await output.finish();
    assert.deepEqual(await readFuseFile(fs, `/${flag}`), bytes(flag === "a" ? "abcdX" : "aXcd"));
  }
});

test("retained output rejects invalid, cancelled and nonseekable operations without writing", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const output = await openFileOutput({ fs, signal: new AbortController().signal }, "/output", { flag: "w" });
  await assert.rejects(output.seek(-1n), { code: "EINVAL" });
  const controller = new AbortController();
  controller.abort(false);
  await assert.rejects(output.seek(2n, { signal: controller.signal }), reason => reason === false);
  assert.equal(output.position, 0n);
  await output.finish();
  const pipeFs = new Proxy(fs, { get(target, property) {
    if (property === "fileInfo") return async () => ({ seekable: false });
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const pipe = await openFileOutput({ fs: pipeFs, signal: new AbortController().signal }, "/pipe", { flag: "w" });
  await assert.rejects(pipe.seek(2n), { code: "ESPIPE" });
  await pipe.sink.write(bytes("ok"));
  await pipe.finish();
  assert.deepEqual(await readFuseFile(fs, "/pipe"), bytes("ok"));
});
