import { readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { openFileOutput } from "../../src/contracts/filesystem-output.js";
import { agentCommands } from "../../src/index.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";

test("actual Shell custom output API retains the native-qualified renamed target", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs });
  context.after(() => shell.dispose());
  shell.register({ name: "retained", async execute(invocation) {
    const target = await openFileOutput(invocation, "/out", { flag: "w" });
    await target.sink.write(Uint8Array.of(97));
    await renameFusePath(fs, "/out", "/moved");
    await target.sink.write(Uint8Array.of(98));
    await target.finish();
    const moved = await readFuseFile(fs, "/moved");
    let out = 0;
    try { await statFusePath(fs, "/out"); } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      out = 1;
    }
    await invocation.stdout.write(Buffer.from(`moved=<${Buffer.from(moved).toString()}>;out=${out}`));
    return { exitCode: 0 };
  } });
  const result = await shell.exec("retained");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "6d6f7665643d3c61623e3b6f75743d31");
  assert.deepEqual(await readFuseFile(fs, "/moved"), Uint8Array.of(97, 98));
  await assert.rejects(statFusePath(fs, "/out"), { code: "ENOENT" });
});

for (const maximum of [2, 3]) test(`canonical named bytes and stdout share one actual Shell budget: ${maximum}`, async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes: maximum } });
  context.after(() => shell.dispose());
  shell.register({ name: "write", async execute(invocation) {
    const target = await openFileOutput(invocation, "/out", { flag: "w" });
    await target.sink.write(Uint8Array.of(0, 255));
    await target.finish();
    await invocation.stdout.write(Uint8Array.of(128));
    return { exitCode: 0 };
  } });
  if (maximum === 2) await assert.rejects(shell.exec("write"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  else {
    const result = await shell.exec("write");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(128));
  }
  assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.of(0, 255));
});

function nativeFixture(maxOutputBytes = 4096, maxFileSystemOperations = 2048) {
  const backing = createMemoryFuseFileSystem(), fs = { ...backing };
  const state = { opens: 0, creates: 0, writes: 0, active: 0 };
  const open = fs.open.bind(fs), create = fs.create!.bind(fs), write = fs.write!.bind(fs), release = fs.release.bind(fs);
  fs.open = async (...args) => { const fh = await open(...args); state.opens++; state.active++; return fh; };
  fs.create = async (...args) => { const result = await create(...args); state.creates++; state.active++; return result; };
  fs.write = async (...args) => { state.writes++; return write(...args); };
  fs.release = async (...args) => { try { await release(...args); } finally { state.active--; } };
  const shell = new Shell({ fs, limits: { maxFileSystemOperations, maxOutputBytes } }).use(agentCommands());
  return { backing, shell, state };
}

test("native redirection preserves whole concurrent appends and retained handles", async context => {
  const { backing, shell, state } = nativeFixture();
  context.after(() => shell.dispose());
  const lines = ["alpha", "bravo", "charlie", "delta"];
  const results = await Promise.all(lines.map(line => shell.exec(`echo ${line} >> /out`)));
  for (const result of results) assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(state.creates, 4);
  assert.equal(state.opens, 0);
  assert.deepEqual(new TextDecoder().decode(await readFuseFile(backing, "/out")).trim().split("\n").sort(), lines);
  shell.register({ name: "native", async execute(invocation) {
    const descriptor = await openCommandFile(invocation, "/out", { flag: "r", access: "readwrite" });
    try {
      await renameFusePath(backing, "/out", "/moved");
      await descriptor.write(0n, Uint8Array.of(90));
    } finally { await descriptor.release(); }
    return { exitCode: 0 };
  } });
  const native = await shell.exec("native");
  assert.equal(native.exitCode, 0, native.stderr);
  assert.equal((await readFuseFile(backing, "/moved"))[0], 90);
  assert.equal(state.opens, 1);
  assert.equal(state.active, 0);
});

test("native redirection retains one descriptor across tiny writes", async context => {
  const { backing, shell, state } = nativeFixture();
  context.after(() => shell.dispose());
  shell.register({ name: "fragments", async execute(invocation) {
    for (let index = 0; index < 1024; index++) await invocation.stdout.write(Uint8Array.of(120));
    return { exitCode: 0 };
  } });
  const result = await shell.exec("fragments > /out");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(1024).fill(120));
  assert.equal(state.creates, 1);
  assert.equal(state.active, 0);
  assert.equal(state.opens, 0);
});

test("native redirection enforces output limits and releases the failed descriptor", async context => {
  const { backing, shell, state } = nativeFixture(2);
  context.after(() => shell.dispose());
  await writeFuseFile(backing, "/out", Uint8Array.of(90));
  await assert.rejects(shell.exec("printf abc > /out"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array());
  assert.equal(state.writes, 0);
  assert.equal(state.active, 0);
});

test("native output opens one writable handle", async context => {
  const { backing, shell, state } = nativeFixture();
  context.after(() => shell.dispose());
  const result = await shell.exec("printf abc > /out");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/out")), "abc");
  assert.equal(state.opens, 0);
  assert.equal(state.creates, 1);
  assert.equal(state.active, 0);
});
