import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createOpCommand, type OpCommandContext } from "./index.js";

async function fixture() {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  const fs = memory;
  const context: CommandContext = { command: "op", args: ["inject"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const run = async (action: (write: NonNullable<OpCommandContext["writeFile"]>) => Promise<void>) => {
    const command = createOpCommand({ handlers: { inject: async (_request, invocation) => {
      await action(invocation.writeFile!); return { exitCode: 0 };
    } } });
    assert.equal((await command.execute(context)).exitCode, 0);
  };
  return { memory, fs, run };
}

test("native OP output requires explicit overwrite and truncates with private permissions", async () => {
  const { memory, run } = await fixture();
  await writeFuseFile(memory, "/work/output", new TextEncoder().encode("previous longer value"));
  await setattrFusePath(memory, "/work/output", { mode: 0o644 });
  const before = await statFusePath(memory, "/work/output");
  await run(async write => {
    await assert.rejects(write("output", Uint8Array.of(1)), { code: "EEXIST" });
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/work/output")), "previous longer value");
    assert.equal((await statFusePath(memory, "/work/output")).mode! & 0o777, 0o644);
    assert.equal(await write("output", Uint8Array.of(1, 2), { overwrite: true }), "/work/output");
  });
  assert.deepEqual(await readFuseFile(memory, "/work/output"), Uint8Array.of(1, 2));
  const after = await statFusePath(memory, "/work/output");
  assert.equal(after.ino, before.ino);
  assert.equal(after.mode! & 0o777, 0o600);
});

for (const overwrite of [false, true]) test(`native OP output refuses final symlinks (overwrite=${overwrite})`, async () => {
  const { memory, run } = await fixture();
  await writeFuseFile(memory, "/work/source", Uint8Array.of(99));
  await symlinkFusePath(memory, "source", "/work/output");
  await run(async write => { await assert.rejects(write("output", Uint8Array.of(1), { overwrite })); });
  assert.equal(await readlinkFusePath(memory, "/work/output"), "source");
  assert.deepEqual(await readFuseFile(memory, "/work/source"), Uint8Array.of(99));
});

test("native OP output applies requested mode and accounts for partial bounded writes", async () => {
  const { memory, fs, run } = await fixture();
  const write = fs.write!.bind(fs), chunks: number[] = [], offsets: bigint[] = [];
  fs.write = async (ino, fh, offset, bytes, options) => {
    chunks.push(bytes.length); offsets.push(offset);
    return write(ino, fh, offset, bytes.subarray(0, 4093), options);
  };
  const bytes = Uint8Array.from({ length: 40001 }, (_, index) => index % 251);
  await run(async write => { await write("output", bytes, { mode: 0o640 }); });
  assert.deepEqual(await readFuseFile(memory, "/work/output"), bytes);
  assert.equal((await statFusePath(memory, "/work/output")).mode! & 0o777, 0o640);
  assert.ok(chunks.every(length => length <= 16384));
  assert.equal(offsets[0], 0n);
  assert.equal(offsets[1], 4093n);
});

test("native OP output refuses directories without enforced permissions before creation", async () => {
  const { memory, fs, run } = await fixture();
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return new TextDecoder().decode(args[1]) === "work" ? { ...entry, attr: { ...entry.attr, permissions: false } } : entry;
  };
  await run(async write => { await assert.rejects(write("output", Uint8Array.of(1)), /permissions/); });
  assert.deepEqual(await readFuseDirectory(memory, "/work"), []);
});

test("native OP overwrite keeps its retained file when the pathname is replaced after open", async () => {
  const { memory, fs, run } = await fixture();
  await writeFuseFile(memory, "/work/output", Uint8Array.of(99));
  const open = fs.open.bind(fs);
  fs.open = async (...args) => {
    const result = await open(...args);
    fs.open = open;
    await renameFusePath(memory, "/work/output", "/work/moved");
    await writeFuseFile(memory, "/work/output", Uint8Array.of(88));
    return result;
  };
  await run(async write => { await write("output", Uint8Array.of(1), { overwrite: true }); });
  assert.deepEqual(await readFuseFile(memory, "/work/moved"), Uint8Array.of(1));
  assert.deepEqual(await readFuseFile(memory, "/work/output"), Uint8Array.of(88));
});
