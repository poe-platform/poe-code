import { setattrFusePath, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";
import { openFileOutput } from "../../src/contracts/filesystem-output.js";
import { Shell } from "../../src/shell/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { createPrintfCommand } from "../../src/commands/printf/index.js";

test("actual Shell printf redirection writes a MiB in 16 KiB chunks and cat reads bounded 64 KiB chunks", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(1024 * 1024).fill(98);
  await writeFuseFile(fs, "/read1m", bytes);
  await writeFuseFile(fs, "/write1m", Uint8Array.of(1, 2, 3));
  const writes: number[] = [], reads: number[] = [], effects: string[] = [];
  const write = fs.write!.bind(fs), read = fs.read.bind(fs), setattr = fs.setattr!.bind(fs);
  fs.write = async (...args) => { writes.push(args[3].length); effects.push("write"); return write(...args); };
  fs.read = async (...args) => { reads.push(args[3]); return read(...args); };
  fs.setattr = async (...args) => {
    const value = await setattr(...args);
    if (args[1].size === 0n) { effects.push("truncate"); assert.equal(value.size, 0n); }
    return value;
  };
  const shell = new Shell({ fs, env: { HOME: "/" }, commands: new CommandRegistry([...streamCommands(), createPrintfCommand()]) });
  try {
    const result = await shell.exec("payload=$(cat ~/read1m); printf '%s' \"$payload\" > ~/write1m");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(writes, Array.from({ length: 64 }, () => 16 * 1024));
    assert.deepEqual(effects, ["truncate", ...Array.from({ length: 64 }, () => "write")]);
    assert.deepEqual(reads, Array.from({ length: 17 }, () => 64 * 1024));
    const actual = await readFuseFile(fs, "/write1m");
    assert.equal(createHash("sha256").update(actual).digest("hex"), createHash("sha256").update(bytes).digest("hex"));
    reads.length = 0;
    const discarded = await shell.exec("cat ~/read1m > /dev/null");
    assert.equal(discarded.exitCode, 0, discarded.stderr);
    assert.deepEqual(reads, Array.from({ length: 17 }, () => 64 * 1024));
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("actual Shell truncates before a command starts and preserves short write progress", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", Uint8Array.of(99));
  const bytes = Uint8Array.from({ length: 4 * 1024 * 1024 + 17 }, (_, index) => index % 251);
  const sizes: number[] = [];
  const write = fs.write!.bind(fs);
  fs.write = async (ino, fh, offset, chunk, options) => {
    sizes.push(chunk.length);
    return write(ino, fh, offset, chunk.subarray(0, 1024 * 1024), options);
  };
  const commands = new CommandRegistry([{ name: "emit", async execute(context) {
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array());
    await context.stdout.write(bytes);
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs, commands });
  try {
    const result = await shell.exec("emit > /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(sizes[0], 4 * 1024 * 1024);
    assert.ok(sizes.every(size => size <= 4 * 1024 * 1024));
    assert.equal(sizes.length, 5);
    assert.deepEqual(await readFuseFile(fs, "/out"), bytes);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("large descriptor writes yield to scheduled cancellation after an acknowledged chunk", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(4 * 1024 * 1024 + 1).fill(71);
  const controller = new AbortController(), reason = new Error("cancelled after write");
  const write = fs.write!.bind(fs);
  const lengths: number[] = [];
  fs.write = async (...args) => {
    const count = await write(...args);
    lengths.push(count);
    return count;
  };
  const target = await openFileOutput({ fs, signal: controller.signal }, "/out", { flag: "w" });
  const timer = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(target.sink.write(bytes), error => error === reason);
    await assert.rejects(target.finish(), error => error === reason);
    assert.deepEqual(lengths, [4 * 1024 * 1024]);
    assert.deepEqual(await readFuseFile(fs, "/out"), bytes.subarray(0, 4 * 1024 * 1024));
  } finally { clearImmediate(timer); await fs.destroy(); }
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

for (const flag of ["w", "a"] as const) for (const chunkSize of [1, 8]) test(`native output retains one handle: ${flag}, 32 bytes/${chunkSize}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = memory;
  let creates = 0, writes = 0, releases = 0;
  const create = fs.create!.bind(fs), write = fs.write!.bind(fs), append = fs.append!.bind(fs), release = fs.release.bind(fs);
  fs.create = async (...args) => { creates++; return create(...args); };
  fs.write = async (...args) => { assert.equal(flag, "w"); writes++; return write(...args); };
  fs.append = async (...args) => { assert.equal(flag, "a"); writes++; return append(...args); };
  fs.release = async (...args) => { releases++; return release(...args); };
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag });
  const reused = new Uint8Array(chunkSize);
  for (let offset = 0; offset < 32; offset += chunkSize) {
    for (let index = 0; index < chunkSize; index++) reused[index] = offset + index;
    await target.sink.write(reused);
    reused.fill(255);
  }
  await target.finish();
  assert.equal(creates, 1);
  assert.equal(releases, 1);
  assert.equal(writes, 32 / chunkSize);
  assert.deepEqual(await readFuseFile(memory, "/out"), Uint8Array.from({ length: 32 }, (_, index) => index));
});

for (const reason of [new FsError("ENOTSUP"), undefined, null, false, 0, "", NaN]) test(`native failure never replays or changes identity: ${String(reason)}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = memory;
  const release = deferred(), entered = deferred();
  const write = fs.write!.bind(fs);
  let writes = 0, joined = false;
  fs.write = async (...args) => {
    writes++;
    await write(...args);
    entered.resolve();
    await release.promise;
    joined = true;
    throw reason;
  };
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "w" });
  let settled = false;
  const writing = target.sink.write(Uint8Array.of(65));
  void writing.then(() => { settled = true; }, () => { settled = true; });
  await entered.promise;
  assert.equal(settled, false);
  release.resolve();
  await assert.rejects(writing, error => Object.is(error, reason));
  await assert.rejects(target.finish(), error => Object.is(error, reason));
  assert.equal(joined, true);
  assert.equal(writes, 1);
  assert.deepEqual(await readFuseFile(memory, "/out"), Uint8Array.of(65));
});

test("native acknowledgment preserves backpressure and producer reuse", async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = memory;
  const entered = deferred(), release = deferred();
  const write = fs.write!.bind(fs);
  fs.write = async (...args) => { entered.resolve(); await release.promise; return write(...args); };
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "w" });
  const borrowed = Uint8Array.of(0, 255, 128);
  let settled = false;
  const writing = target.sink.write(borrowed).then(() => { settled = true; });
  await entered.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release.resolve();
  await writing;
  borrowed.fill(1);
  await target.finish();
  assert.deepEqual(await readFuseFile(memory, "/out"), Uint8Array.of(0, 255, 128));
});

for (const chunkSize of [1, 8]) test(`Memory Shell uses no per-chunk pathname or EOF probes: 32/${chunkSize}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const native = memory;
  const calls = { lookup: 0, getattr: 0, seekEnd: 0, write: 0, append: 0, create: 0 };
  const fs = new Proxy(native, { get(target, key) {
    const member: unknown = Reflect.get(target, key, target);
    if (typeof member !== "function") return member;
    return (...args: unknown[]) => {
      if (Object.hasOwn(calls, key)) calls[key as keyof typeof calls]++;
      return Reflect.apply(member, target, args);
    };
  } });
  const commands = new CommandRegistry([{ name: "emit", async execute(context) {
    const before = { ...calls };
    const borrowed = new Uint8Array(chunkSize).fill(65);
    for (let offset = 0; offset < 32; offset += chunkSize) await context.stdout.write(borrowed);
    assert.equal(calls.lookup, before.lookup);
    assert.equal(calls.getattr, before.getattr);
    assert.equal(calls.seekEnd, before.seekEnd);
    assert.equal(calls.append, before.append);
    assert.equal(calls.write - before.write, 32 / chunkSize);
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs, commands });
  try {
    const result = await shell.exec("emit > /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(calls.create, 1);
  } finally { await shell.dispose(); }
  assert.deepEqual(await readFuseFile(memory, "/out"), new Uint8Array(32).fill(65));
});

for (const flag of [">", ">>"]) test(`actual Shell ${flag} descriptor pins its resource and respects external append/truncate`, async () => {
  const fs = createMemoryFuseFileSystem();
  const encode = (text: string) => new TextEncoder().encode(text);
  await writeFuseFile(fs, "/out", encode("seed"));
  const commands = new CommandRegistry([{ name: "interleave", async execute(context) {
    await context.stdout.write(encode("ab"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), flag === ">" ? "ab" : "seedab");
    await writeFuseFile(fs, "/out", encode("XY"), {flag:'a'});
    await context.stdout.write(encode("c"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), flag === ">" ? "abcY" : "seedabXYc");
    await setattrFusePath(fs, "/out", { size: 1n });
    await context.stdout.write(encode("d"));
    assert.deepEqual(await readFuseFile(fs, "/out"), flag === ">" ? Uint8Array.of(97, 0, 0, 100) : encode("sd"));
    await renameFusePath(fs, "/out", "/old");
    await writeFuseFile(fs, "/out", encode("replacement"));
    await context.stdout.write(encode("e"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "replacement");
    assert.deepEqual(await readFuseFile(fs, "/old"), flag === ">" ? Uint8Array.of(97, 0, 0, 100, 101) : encode("sde"));
    return { exitCode: 0 };
  } }]);
  const shell = new Shell({ fs: fs, commands });
  try {
    const result = await shell.exec(`interleave ${flag} /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("actual Shell descriptor duplicates share offsets while nested opens retain independent offsets", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new Uint8Array());
  const commands = new CommandRegistry([{ name: "put", async execute(context) { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } }]);
  const shell = new Shell({ fs: fs, commands });
  try {
    const result = await shell.exec("{ put abc >&3; put XY > /out; put Z >&4; } 3> /out 4>&3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.of(88, 89, 0, 90));
  } finally { await shell.dispose(); }
});


for (const reason of [new FsError("EPIPE"), false, 0]) test(`native writer failure closes downstream capability: ${String(reason)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  fs.write = async () => { throw reason; };
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "w" });
  await assert.rejects(target.sink.write(Uint8Array.of(65)), error => error === reason);
  assert.equal(target.sink.ownedOutput!.consumerClosed.aborted, true);
  assert.equal(target.sink.ownedOutput!.consumerClosed.reason, reason);
  await assert.rejects(target.sink.write(Uint8Array.of(66)), error => error === reason);
  await assert.rejects(target.finish(), error => error === reason);
});
