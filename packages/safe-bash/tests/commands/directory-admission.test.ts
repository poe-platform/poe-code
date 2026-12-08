import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry } from "../../src/contracts/index.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { createStandardCommands, standardCommands } from "../../src/commands/index.js";
import { createAgentCommands, agentCommands } from "../../src/plugins/index.js";
import { createAgentCommands as createDefaultCommands, agentCommands as defaultCommands } from "../../src/index.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { createDirectoryReader } from "../../src/commands/directory-admission.js";
import { run } from "./helpers.js";

const originalSort = Array.prototype.sort;

const routes: readonly [string, (fs: FuseFileSystem, options: { maxDirectoryEntries?: number }) => Shell][] = [
  ["standard factory", (fs, options) => new Shell({ fs, commands: new CommandRegistry(createStandardCommands(options)) })],
  ["standard plugin", (fs, options) => new Shell({ fs }).use(standardCommands(options))],
  ["agent factory", (fs, options) => new Shell({ fs, commands: new CommandRegistry(createAgentCommands(options)) })],
  ["agent plugin", (fs, options) => new Shell({ fs }).use(agentCommands(options))],
  ["default factory", (fs, options) => new Shell({ fs, commands: new CommandRegistry(createDefaultCommands(options)) })],
  ["default plugin", (fs, options) => new Shell({ fs }).use(defaultCommands(options))],
];

for (const [name, create] of routes) {
  test(`directory admission forwards the cap through ${name}`, async context => {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/a", new Uint8Array());
    await fs.writeFile("/b", new Uint8Array());
    const read = fs.fuse!.readdir.bind(fs.fuse!);
    const limits: number[] = [];
    fs.fuse!.readdir = async (...args) => { limits.push(args[3]); return read(...args); };
    const shell = create(fs.fuse!, { maxDirectoryEntries: 1 });
    context.after(() => shell.dispose());
    const result = await shell.exec("ls /");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /EFBIG/u);
    assert.ok(limits.length > 0);
    assert.ok(limits.every(maximum => maximum <= 2));
  });

  test(`directory admission validates ${name} configuration`, async () => {
    for (const maxDirectoryEntries of [-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(async () => {
        const shell = create(createMemoryFileSystem().fuse!, { maxDirectoryEntries });
        try { await shell.exec("ls /"); }
        finally { await shell.dispose(); }
      }, RangeError);
    }
  });
}

test("directory admission defaults to unlimited, accepts explicit Infinity and keeps zero valid", async context => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/empty");
  const read = fs.fuse!.readdir.bind(fs.fuse!);
  const limits: number[] = [];
  fs.fuse!.readdir = async (...args) => { limits.push(args[3]); return read(...args); };
  const defaults = new Shell({ fs: fs.fuse! }).use(standardCommands());
  const unlimited = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: Infinity }));
  const zero = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 0 }));
  context.after(async () => { await defaults.dispose(); await unlimited.dispose(); await zero.dispose(); });
  assert.equal((await defaults.exec("ls /")).exitCode, 0);
  assert.equal((await unlimited.exec("ls /")).exitCode, 0);
  assert.equal((await zero.exec("ls -a /empty")).stdout, ".\n..\n");
  await fs.writeFile("/empty/a", new Uint8Array());
  assert.equal((await zero.exec("ls /empty")).exitCode, 1);
  assert.deepEqual(limits.slice(-2), [1, 1]);
  assert.ok(limits.some(maximum => maximum > 1));
});

test("directory admission rejects an oversized native page before inspecting entries", async context => {
  const fs = createMemoryFileSystem();
  const entries = Array.from({ length: 3 }, (_, index) => ({ name: Uint8Array.of(97 + index), type: "file" as const, nextOffset: BigInt(index + 1) }));
  Object.defineProperty(entries, 0, { get() { assert.fail("oversized page must not be inspected"); } });
  fs.fuse!.readdir = async () => ({ entries, eof: true });
  const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 1 }));
  context.after(() => shell.dispose());
  const result = await shell.exec("ls /");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EIO/u);
});

test("directory admission avoids redundant ls sorting and orders synthetic entries", async context => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/entries");
  for (const name of ["!", ".hidden", "A", "z"]) await fs.writeFile(`/entries/${name}`, new Uint8Array());
  const entries = (await fs.readdir("/entries")).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  fs.fuse!.readdir = async () => ({ entries: entries.map((entry, index) => ({ ...entry, name: new TextEncoder().encode(entry.name), nextOffset: BigInt(index + 1) })), eof: true });
  const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 4 }));
  context.after(() => shell.dispose());
  const sort = Array.prototype.sort;
  let sorts = 0;
  Array.prototype.sort = function (this: unknown[], compare) {
    if (this.includes("!") && this.includes("z")) sorts++;
    return sort.call(this, compare);
  };
  context.after(() => { Array.prototype.sort = sort; });
  assert.equal((await shell.exec("ls -a /entries")).stdout, "!\n.\n..\n.hidden\nA\nz\n");
  assert.equal((await shell.exec("ls -ar /entries")).stdout, "z\nA\n.hidden\n..\n.\n!\n");
  assert.equal(sorts, 0);
  ["z", "!"].sort();
  assert.equal(sorts, 1, "the observer must detect a matching sort");
});

test("directory admission sort observer restores the original method", () => {
  assert.equal(Array.prototype.sort, originalSort);
});

test("directory admission enters the registered checkpoint before processing entries", async () => {
  const fs = createMemoryFileSystem();
  const controller = new AbortController();
  const entries = [{ name: "a", type: "file" as const }];
  const { context } = await run("true", [], { fs, signal: controller.signal });
  const failure = new Error("checkpoint budget");
  let checkpoints = 0;
  fs.fuse!.readdir = async (_ino, _dh, offset, maximum, options) => {
    assert.equal(options?.signal, controller.signal);
    assert.equal(maximum, 2);
    return { entries: entries.slice(Number(offset), Number(offset) + maximum).map((entry, index) => ({ ...entry, name: new TextEncoder().encode(entry.name), nextOffset: offset + BigInt(index + 1) })), eof: Number(offset) + maximum >= entries.length };
  };
  registerYieldCheckpoint(controller.signal, () => { checkpoints++; throw failure; });
  await assert.rejects(createDirectoryReader(1)(context, "/", true), error => error === failure);
  assert.equal(checkpoints, 1);
});

test("directory admission checkpoints its ordered scan in bounded batches", async () => {
  const fs = createMemoryFileSystem();
  const controller = new AbortController();
  const entries = Array.from({ length: 257 }, (_, index) => ({ name: String(index).padStart(3, "0"), type: "file" as const }));
  const { context } = await run("true", [], { fs, signal: controller.signal });
  fs.fuse!.readdir = async (_ino, _dh, offset, maximum, options) => {
    assert.equal(options?.signal, controller.signal);
    assert.ok(maximum <= 128);
    return { entries: entries.slice(Number(offset), Number(offset) + maximum).map((entry, index) => ({ ...entry, name: new TextEncoder().encode(entry.name), nextOffset: offset + BigInt(index + 1) })), eof: Number(offset) + maximum >= entries.length };
  };
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { checkpoints++; });
  const result = await createDirectoryReader(257)(context, "/", true);
  assert.deepEqual(result, entries);
  assert.equal(result.length, 257);
  assert.equal(checkpoints, 2);
});

for (const reason of [false, null, 0, ""]) {
  test(`directory admission checks cancellation before the backend: ${JSON.stringify(reason)}`, async () => {
    const fs = createMemoryFileSystem();
    const controller = new AbortController();
    controller.abort(reason);
    fs.fuse!.readdir = async () => assert.fail("already-cancelled reads must not reach the backend");
    await assert.rejects(run("ls", ["/"], { fs, signal: controller.signal }), error => Object.is(error, reason));
  });

  test(`directory admission yields a real cancellation turn before processing: ${JSON.stringify(reason)}`, async context => {
    const fs = createMemoryFileSystem();
    const controller = new AbortController();
    let abort: ReturnType<typeof setImmediate> | undefined;
    context.after(() => { if (abort) clearImmediate(abort); });
    fs.fuse!.readdir = async () => {
      abort = setImmediate(() => controller.abort(reason));
      return { entries: [{ name: Uint8Array.of(97), type: "file", nextOffset: 1n }], eof: true };
    };
    await assert.rejects(run("ls", ["/"], { fs, signal: controller.signal }), error => Object.is(error, reason));
  });
}

test("directory admission preserves lexical order for an unordered host", async context => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/entries");
  for (const name of ["a", "Z", "é"]) await fs.writeFile(`/entries/${name}`, new Uint8Array());
  const entries = await fs.readdir("/entries");
  fs.fuse!.readdir = async () => ({ entries: [...entries].reverse().map((entry, index) => ({ ...entry, name: new TextEncoder().encode(entry.name), nextOffset: BigInt(index + 1) })), eof: true });
  const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 3 }));
  context.after(() => shell.dispose());
  assert.equal((await shell.exec("ls /entries")).stdout, "Z\na\né\n");
  assert.equal((await shell.exec("find /entries -mindepth 1")).stdout, "/entries/Z\n/entries/a\n/entries/é\n");
});

test("directory admission preserves cp preflight retry and directory creation", async context => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/source");
  await fs.writeFile("/source/a", new Uint8Array());
  await fs.writeFile("/source/b", new Uint8Array());
  const read = fs.fuse!.readdir.bind(fs.fuse!);
  const calls: number[] = [];
  fs.fuse!.readdir = async (...args) => { calls.push(args[3]); return read(...args); };
  const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 1 }));
  context.after(() => shell.dispose());
  const result = await shell.exec("cp -r /source /target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EFBIG/u);
  assert.deepEqual(calls, [2, 2]);
  assert.equal((await fs.stat("/target")).type, "directory");
  assert.deepEqual(await fs.readdir("/target"), []);
});

for (const source of ["find / -mindepth 1", "find / -maxdepth 0 -empty"]) {
  test(`directory admission applies to ${source}`, async context => {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/a", new Uint8Array());
    await fs.writeFile("/b", new Uint8Array());
    const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 1 }));
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  });
}

for (const source of ["rm -d /directory", "rmdir /directory"]) {
  test(`directory admission refuses missing native removal before changing ${source}`, async context => {
    const fs = createMemoryFileSystem();
    await fs.mkdir("/directory");
    await fs.writeFile("/directory/a", new Uint8Array());
    await fs.writeFile("/directory/b", new Uint8Array());
    delete fs.fuse!.rmdir;
    const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 1 }));
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.equal((await fs.stat("/directory/a")).type, "file");
  });
}

for (const reason of [false, null, 0, ""]) {
  test(`directory admission keeps cancellation primary: ${JSON.stringify(reason)}`, async context => {
    const fs = createMemoryFileSystem();
    const controller = new AbortController();
    fs.fuse!.readdir = async () => { controller.abort(reason); return { entries: [{ name: new TextEncoder().encode("a"), type: "file", nextOffset: 1n }], eof: true }; };
    const shell = new Shell({ fs: fs.fuse! }).use(standardCommands({ maxDirectoryEntries: 0 }));
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec("ls /", { signal: controller.signal }), error => Object.is(error, reason));
  });
}
