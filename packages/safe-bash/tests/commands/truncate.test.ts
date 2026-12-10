import { createDeviceFuseFileSystem, linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, renameFusePath, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, type FuseInode, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandRegistry, createCommandArguments, FsError, toByteSource, type CommandContext, type InvocationCleanup } from "../../src/contracts/index.js";

import { shellValueFromBytes } from "../../src/contracts/value.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { PublicDiagnostic } from "../../src/diagnostics.js";
import { Shell } from "../../src/shell/index.js";
import { truncateCommand, type TruncateCommandsOptions } from "../../src/commands/truncate.js";

async function fixture() {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work/directory", { recursive: true });
  await writeFuseFile(memory, "/work/target", new TextEncoder().encode("abcdef"));
  await writeFuseFile(memory, "/work/reference", new TextEncoder().encode("1234567"));
  await linkFusePath(memory, "/work/target", "/work/alias");
  await symlinkFusePath(memory, "target", "/work/symlink");
  await symlinkFusePath(memory, "referent", "/work/dangling");
  const native = memory;
  const fs: FuseFileSystem = {
    ...native,
    async lookup(...args) {
      const entry = await native.lookup(...args);
      return { ...entry, attr: { ...entry.attr, ioBlockSize: 4096n, preferredIoBlockSize: 4096n } };
    },
    async getattr(...args) {
      return { ...await native.getattr(...args), ioBlockSize: 4096n, preferredIoBlockSize: 4096n };
    },
  };
  const originalInode = (await statFusePath(memory, "/work/target")).ino;
  const effects = async () => {
    const result: Record<string, unknown> = {};
    for (const name of ["target", "reference", "alias", "symlink", "dangling", "referent", "new", "-"]) {
      try {
        const stat = await statFusePath(memory, `/work/${name}`, {followFinal:false});
        result[name] = { type: stat.type, size: Number(stat.size), sameOriginalInode: stat.ino === originalInode,
          ...(stat.type === "file" ? { dataHex: Buffer.from(await readFuseFile(memory, `/work/${name}`)).subarray(0, 8192).toString("hex") } : {}) };
      } catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
    }
    return result;
  };
  return { fs, memory, effects };
}

async function resize(args: readonly string[], overrides: Partial<CommandContext> = {}, options: TruncateCommandsOptions = {}) {
  const setup = overrides.fs === undefined ? await fixture() : undefined;
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "truncate", args, cwd: "/work", env: { LC_ALL: "C" }, fs: overrides.fs ?? setup!.fs,
    stdin: { [Symbol.asyncIterator]() { throw new Error("truncate must not acquire stdin"); } },
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
    signal: new AbortController().signal, ...overrides,
  };
  const result = await truncateCommand(options).execute(context);
  return { exitCode: result.exitCode, stdoutHex: Buffer.concat(stdout).toString("hex"), stderrHex: Buffer.concat(stderr).toString("hex"), effects: setup ? await setup.effects() : {} };
}

interface NativeCase {
  name: string; args: string[]; env: Record<string, string>; stdoutHex: string; stderrHex: string; exitCode: number; effects: Record<string, unknown>;
}
const native = (JSON.parse(readFileSync(new URL("./truncate-native.snapshot.json", import.meta.url), "utf8")) as { cases: NativeCase[] }).cases;
for (const entry of native) {
  if (entry.args.includes("--version")) continue;
  test(`truncate GNU 8.30 ${entry.name}`, async () => {
    assert.deepEqual(await resize(entry.args, { env: { LC_ALL: "C", ...entry.env } }), {
      stdoutHex: entry.stdoutHex, stderrHex: entry.stderrHex, exitCode: entry.exitCode, effects: entry.effects,
    });
  });
}

test("truncate identifies the virtual implementation without claiming GNU authorship", async () => {
  assert.equal(Buffer.from((await resize(["--version"])).stdoutHex, "hex").toString(), "truncate (virtual-bash)\n");
});

test("truncate configured default umask applies only to creation", async () => {
  const setup = await fixture();
  await setattrFusePath(setup.memory, "/work/target", {mode:0o620});
  assert.equal((await resize(["-s1", "target", "new"], { fs: setup.fs })).exitCode, 0);
  assert.equal((await statFusePath(setup.memory, "/work/new")).mode! & 0o777, 0o644);
  assert.equal((await statFusePath(setup.memory, "/work/target")).mode! & 0o777, 0o620);
});

test("truncate configured settings reject invalid metadata options synchronously", () => {
  for (const options of [{ umask: -1 }, { umask: 0o1000 }, { umask: 0.5 },
    { limits: { maxEntries: 0 } }, { limits: { maxOutputBytes: -Infinity } },
    { limits: { maxArgumentBytes: NaN } }, { limits: { maxDepth: -1 } },
    { limits: { maxAttempts: 0 } }]) assert.throws(() => truncateCommand(options), RangeError);
});

for (const raw of [false, true]) test(`truncate configured argument bytes admitted before materialization: raw=${raw}`, async () => {
  const setup = await fixture();
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(45, 115, 49)), shellValueFromBytes(Uint8Array.of(255, 255))]);
  const original = TextEncoder.prototype.encode;
  let encoded = 0;
  setup.fs.create = async () => { throw new Error("over-budget argv must not open"); };
  try {
    TextEncoder.prototype.encode = function(input = "") { encoded += input.length; return original.call(this, input); };
    const result = await resize(raw ? argumentValues.args : ["-s1", "é"], { fs: setup.fs, ...(raw ? { argumentValues } : {}) }, { limits: { maxArgumentBytes: 4 } });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "truncate: argument limit exceeded\n");
  } finally { TextEncoder.prototype.encode = original; }
  assert.equal(encoded, Buffer.byteLength("truncate: argument limit exceeded\n"), "only the admitted UTF8 diagnostic is encoded, not rejected argv");
});

test("truncate configured raw argument byte boundary is exact", async () => {
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(45, 115, 49)), shellValueFromBytes(Uint8Array.of(255, 255))]);
  const result = await resize(argumentValues.args, { argumentValues }, { limits: { maxArgumentBytes: 5 } });
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "truncate: cannot open ''$'\\377\\377' for writing: Operation not supported\n");
});

test("truncate configured argument limit can exceed 65536 bytes", async () => {
  const setup = await fixture();
  const path = "x".repeat(65534);
  const result = await resize(["-s1", path], { fs: setup.fs }, { limits: { maxArgumentBytes: 100000 } });
  assert.equal(result.exitCode, 1);
  assert.match(Buffer.from(result.stderrHex, "hex").toString(), /File name too long/);
});

for (const spare of [0, 1]) test(`truncate configured aggregate output counts stdout before diagnostic: spare=${spare}`, async () => {
  const help = Buffer.from((await resize(["--help"])).stdoutHex, "hex");
  const diagnostic = "truncate: é\n";
  let stdout = 0, stderr = "";
  const result = await resize(["--help"], {
    stdout: { async write(bytes) { stdout += bytes.length; throw new PublicDiagnostic("é"); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  }, { limits: { maxOutputBytes: help.length + Buffer.byteLength(diagnostic) - spare } });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, help.length);
  assert.equal(stderr, spare === 0 ? diagnostic : "");
});

test("truncate configured output cap includes earlier ordinary and outer diagnostics", async () => {
  const setup = await fixture();
  const ordinary = "truncate: cannot open 'target' for writing: Permission denied\n";
  let opens = 0, output = "";
  setup.fs.open = async () => { if (++opens === 1) throw new FsError("EACCES"); throw new PublicDiagnostic("secondary"); };
  const result = await resize(["-s1", "target", "target"], { fs: setup.fs, stderr: { async write(bytes) { output += Buffer.from(bytes).toString(); } } }, { limits: { maxOutputBytes: Buffer.byteLength(ordinary) } });
  assert.equal(result.exitCode, 1);
  assert.equal(output, ordinary);
  assert.equal(opens, 2);
});

test("truncate configured output cap rejects whole diagnostics above one MiB", async () => {
  const setup = await fixture();
  setup.fs.lookup = async () => { throw new PublicDiagnostic("x".repeat(1024 * 1024)); };
  const result = await resize(["-r", "reference", "new"], { fs: setup.fs }, { limits: { maxOutputBytes: 1024 * 1024 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderrHex, "");
});

for (const limits of [undefined, { maxOutputBytes: Infinity }]) test(`truncate unlimited output preserves a whole diagnostic above one MiB: ${limits ? "explicit" : "default"}`, async () => {
  const setup = await fixture();
  const detail = "x".repeat(1024 * 1024);
  setup.fs.lookup = async () => { throw new PublicDiagnostic(detail); };
  const result = await resize(["-r", "reference", "new"], { fs: setup.fs }, limits ? { limits } : {});
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderrHex, Buffer.from(`truncate: ${detail}\n`).toString("hex"));
});

test("truncate configured output budget can exceed 32 MiB", async () => {
  const setup = await fixture();
  setup.fs.lookup = async () => { throw new PublicDiagnostic("x".repeat(32 * 1024 * 1024)); };
  const result = await resize(["-r", "reference", "new"], { fs: setup.fs }, { limits: { maxOutputBytes: 64 * 1024 * 1024 } });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "truncate: " + "x".repeat(32 * 1024 * 1024) + "\n");
});

test("truncate cooperatively cancels bounded diagnostic accounting before writing", async () => {
  const setup = await fixture();
  setup.fs.lookup = async () => { throw new PublicDiagnostic("é".repeat(8 * 1024 * 1024)); };
  const controller = new AbortController();
  let written = 0;
  const pending = resize(["-r", "reference", "new"], { fs: setup.fs, signal: controller.signal, stderr: { async write(bytes) { written += bytes.length; } } }, { limits: { maxOutputBytes: 32 * 1024 * 1024 } });
  setImmediate(() => { controller.abort(false); });
  await assert.rejects(pending, reason => reason === false);
  assert.equal(written, 0);
});

test("truncate admits the real diagnostic cap before encoding and never truncates a rejected diagnostic", async () => {
  const setup = await fixture();
  const limit = 32 * 1024 * 1024;
  setup.fs.lookup = async () => { throw new PublicDiagnostic("x".repeat(limit)); };
  const original = TextEncoder.prototype.encode;
  let encoded = 0, written = 0;
  try {
    TextEncoder.prototype.encode = function(input = "") {
      assert.ok(input.length <= 65536, "diagnostics must be admitted and encoded in bounded chunks");
      encoded += input.length;
      return original.call(this, input);
    };
    const result = await resize(["-r", "reference", "new"], { fs: setup.fs, stderr: { async write(bytes) { written += bytes.length; } } }, { limits: { maxOutputBytes: limit } });
    assert.equal(result.exitCode, 1);
  } finally { TextEncoder.prototype.encode = original; }
  assert.equal(encoded, 29, "only admitted arguments and the native lookup path are encoded");
  assert.equal(written, 0);
});

test("truncate admits exactly the real stderr cap with UTF8 bytes and bounded sink chunks", async () => {
  const setup = await fixture();
  const limit = 32 * 1024 * 1024;
  setup.fs.lookup = async () => { throw new PublicDiagnostic("é".repeat((limit - 12) / 2) + "x"); };
  let written = 0;
  const result = await resize(["-r", "reference", "new"], { fs: setup.fs, stderr: { async write(bytes) {
    assert.ok(bytes.length <= 65536);
    written += bytes.length;
  } } }, { limits: { maxOutputBytes: limit } });
  assert.equal(result.exitCode, 1);
  assert.equal(written, limit);
});

test("truncate admits raw argv by its bytes rather than lossy display re-encoding", async () => {
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(45, 115)), shellValueFromBytes(new Uint8Array(60000).fill(255)), shellValueFromBytes(Uint8Array.of(110))]);
  const result = await resize(argumentValues.args, { argumentValues });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), `truncate: Invalid number: '${"\\377".repeat(60000)}'\n`);
});

test("truncate preserves raw diagnostic bytes without Buffer and never aliases invalid UTF8 paths", async () => {
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(45, 114)), shellValueFromBytes(Uint8Array.of(255)), shellValueFromBytes(Uint8Array.of(110))]);
  const setup = await fixture();
  setup.fs.lookup = async () => { throw new Error("invalid UTF8 path must not reach filesystem"); };
  const original = globalThis.Buffer;
  let stderr = "";
  try {
    Reflect.set(globalThis, "Buffer", undefined);
    const result = await truncateCommand().execute({ command: "truncate", args: argumentValues.args, argumentValues, cwd: "/work", env: { LC_ALL: "C" }, fs: setup.fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() { throw new Error("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 1);
  } finally { Reflect.set(globalThis, "Buffer", original); }
  assert.equal(stderr, "truncate: cannot stat ''$'\\377': Operation not supported\n");
});

interface ParserCase {
  name: string; args: string[]; env: Record<string, string>; virtualIdentity: boolean;
  before: { mode: number; size: number; dataHex: string };
  after: { mode: number; size: number; dataHex: string; sameOriginalInode: boolean };
  expected: { exitCode: number; stdoutHex: string; stderrHex: string };
}
const parser = (JSON.parse(readFileSync(new URL("./truncate-parser.snapshot.json", import.meta.url), "utf8")) as { cases: ParserCase[] }).cases;
for (const entry of parser) test(`truncate ${entry.virtualIdentity ? "intentional identity difference" : "GNU parser"} ${entry.name}`, async () => {
  const setup = await fixture();
  await setattrFusePath(setup.memory, "/work/target", {mode:entry.before.mode & 0o7777});
  const before = await statFusePath(setup.memory, "/work/target");
  assert.deepEqual({ mode: Number(before.mode), size: Number(before.size), dataHex: Buffer.from(await readFuseFile(setup.memory, "/work/target")).toString("hex") }, entry.before);
  const result = await resize(entry.args, { fs: setup.fs, env: { LC_ALL: "C", ...entry.env } });
  assert.equal(result.exitCode, entry.expected.exitCode);
  assert.equal(result.stderrHex, entry.expected.stderrHex);
  if (entry.virtualIdentity) {
    assert.notEqual(result.stdoutHex, entry.expected.stdoutHex);
    assert.equal(Buffer.from(result.stdoutHex, "hex").toString(), "truncate (virtual-bash)\n");
  } else assert.equal(result.stdoutHex, entry.expected.stdoutHex);
  const after = await statFusePath(setup.memory, "/work/target");
  assert.deepEqual({ mode: Number(after.mode), size: Number(after.size), dataHex: Buffer.from(await readFuseFile(setup.memory, "/work/target")).toString("hex"), sameOriginalInode: after.ino === before.ino }, entry.after);
  await assert.rejects(statFusePath(setup.memory, "/work/absent"), { code: "ENOENT" });
});

interface ModeEffect { type: string; mode: number; size: number; sameOriginalInode: boolean; dataHex?: string; target?: string }
interface ModeCase {
  name: string; args: string[]; umask: number; before: Record<string, ModeEffect>; after: Record<string, ModeEffect>;
  stdoutHex: string; stderrHex: string; exitCode: number;
}
const modes = (JSON.parse(readFileSync(new URL("./truncate-modes.snapshot.json", import.meta.url), "utf8")) as { cases: ModeCase[] }).cases;
for (const umask of [0, 0o022, 0o077]) test(`truncate native extra-mask qualification with modeled backend mask077 and virtual ${umask.toString(8)}`, async () => {
  const native = modes.find(entry => entry.umask === 0o077 && JSON.stringify(entry.args) === JSON.stringify(["-s", "2", "target", "new"]));
  assert.ok(native);
  const setup = await fixture();
  await setattrFusePath(setup.memory, "/work/target", {mode:0o640});
  const original = (await statFusePath(setup.memory, "/work/target")).ino;
  const create = setup.fs.create!;
  const supplied: number[] = [];
  setup.fs.create = async (parent, name, options) => {
    assert.equal(options.mode, 0o666 & ~umask);
    supplied.push(options.mode!);
    return create(parent, name, { ...options, mode: options.mode! & ~0o077 });
  };
  const result = await resize(native.args, { fs: setup.fs }, { umask });
  assert.deepEqual([result.exitCode, result.stdoutHex, result.stderrHex], [native.exitCode, native.stdoutHex, native.stderrHex]);
  for (const name of ["target", "new"]) {
    const stat = await statFusePath(setup.memory, `/work/${name}`);
    assert.deepEqual({ type: "file", mode: Number(stat.mode), size: Number(stat.size), sameOriginalInode: stat.ino === original, dataHex: Buffer.from(await readFuseFile(setup.memory, `/work/${name}`)).toString("hex") }, native.after[name]);
  }
  assert.deepEqual(supplied, [0o666 & ~umask]);
  if (umask !== 0o077) assert.notEqual((await statFusePath(setup.memory, "/work/new")).mode! & 0o777, 0o666 & ~umask);
});

for (const entry of modes) {
  test(`truncate matched configured native umask ${entry.name}`, async () => {
    const setup = await fixture();
    await setattrFusePath(setup.memory, "/work/target", {mode:0o640});
    await setattrFusePath(setup.memory, "/work/reference", {mode:0o444});
    const observe = async () => Object.fromEntries(await Promise.all(Object.entries(await setup.effects()).map(async ([name, effect]) => {
      const stat = await statFusePath(setup.memory, `/work/${name}`, {followFinal:false});
      return [name, { ...(effect as object), mode: stat.mode,
        ...(stat.type === "symlink" ? { target: await readlinkFusePath(setup.memory, `/work/${name}`) } : {}) }];
    }))) as Record<string, ModeEffect>;
    assert.deepEqual(await observe(), entry.before);
    const result = await resize(entry.args, { fs: setup.fs }, { umask: entry.umask });
    assert.deepEqual({ stdoutHex: result.stdoutHex, stderrHex: result.stderrHex, exitCode: result.exitCode }, { stdoutHex: entry.stdoutHex, stderrHex: entry.stderrHex, exitCode: entry.exitCode });
    const after = await observe();
    assert.deepEqual(after, entry.after);
  });
}

test("truncate -o uses ioBlockSize with preferredIoBlockSize fallback and supports R/Q suffixes", async () => {
  const mem = createMemoryFuseFileSystem();
  await mkdirFusePath(mem, "/work", { recursive: true });
  await writeFuseFile(mem, "/work/f", new Uint8Array(10));
  const commands = new CommandRegistry();
  commands.register(truncateCommand());
  const sh = new Shell({ fs: mem, cwd: "/work", commands });
  try {
    assert.equal((await statFusePath(mem, "/work/f")).ioBlockSize, 65536n);
    const ioRes = await sh.exec("truncate -o -s 1 /work/f");
    assert.deepEqual([ioRes.exitCode, ioRes.stderr], [0, ""]);
    assert.equal((await statFusePath(mem, "/work/f")).size, 65536n);

    for (const spec of ["0R", "0Q", "0RB", "0QB", "0RiB", "0QiB"]) {
      await writeFuseFile(mem, "/work/f", new Uint8Array(10));
      const res = await sh.exec(`truncate -s ${spec} /work/f`);
      assert.deepEqual([res.exitCode, res.stderr], [0, ""], spec);
      assert.equal((await statFusePath(mem, "/work/f")).size, 0n, spec);
    }
    for (const spec of ["1R", "1Q"]) {
      const res = await sh.exec(`truncate -s ${spec} /work/f`);
      assert.equal(res.exitCode, 1, spec);
      assert.match(res.stderr, /Value too large for defined data type/u, spec);
    }
  } finally { await sh.dispose(); }
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function seekFixture() {
  const setup = await fixture();
  const events: string[] = [];
  const native = { ...setup.fs };
  const referenceEntry = await resolveFusePath(native, "/work/reference");
  const targetEntry = await resolveFusePath(native, "/work/target");
  const targetInodes = new Set<FuseInode>([targetEntry.ino]);
  const metadata: FuseStat = { ...referenceEntry.attr, type: "character", size: 9876n };
  const reference = {
    async seekEnd() { events.push("reference-seek"); return 7n; },
    async release() { events.push("reference-close"); },
  };
  const target = {
    async getattr() { events.push("target-stat"); return metadata; },
    async seekEnd() { events.push("target-seek"); return 7n; },
    async setattr(size: bigint) { events.push(`truncate:${size}`); },
    async release() { events.push("target-close"); },
  };
  setup.fs.lookup = async (...args) => {
    const entry = await native.lookup(...args);
    if (entry.ino === referenceEntry.ino) events.push("reference-stat");
    return entry.ino === referenceEntry.ino || targetInodes.has(entry.ino) ? { ...entry, attr: metadata } : entry;
  };
  setup.fs.getattr = async (ino, fh, options) => targetInodes.has(ino) && fh ? target.getattr() : native.getattr(ino, fh, options);
  setup.fs.open = async (...args) => {
    const { special: ignoredSpecial, ...options } = args[1] ?? {};
    const fh = await native.open(args[0], options);
    events.push(args[0] === referenceEntry.ino ? "reference-open" : "target-open");
    return fh;
  };
  setup.fs.create = async (...args) => {
    const entry = await native.create!(...args);
    targetInodes.add(entry.ino);
    events.push("target-open");
    return entry;
  };
  setup.fs.seekEnd = async (ino, fh, options) => {
    await native.getattr(ino, fh, options);
    const control = ino === referenceEntry.ino ? reference : target;
    const seek = control.seekEnd;
    options?.signal?.throwIfAborted();
    if (!seek) throw new FsError("ENOTSUP");
    return seek.call(control);
  };
  setup.fs.setattr = async (ino, changes, fh, options) => {
    const attr = await native.getattr(ino, fh, options);
    await target.setattr(changes.size!);
    return attr;
  };
  setup.fs.release = async (ino, fh) => {
    await native.release(ino, fh);
    await (ino === referenceEntry.ino ? reference : target).release();
  };
  return { ...setup, events, metadata, reference, target };
}
test("truncate seek reference closes before opening any target and snapshots once", async () => {
  const setup = await seekFixture();
  const result = await resize(["-r", "reference", "target", "target"], { fs: setup.fs });
  assert.equal(result.exitCode, 0, Buffer.from(result.stderrHex, "hex").toString());
  assert.deepEqual(setup.events, ["reference-stat", "reference-stat", "reference-open", "reference-seek", "reference-close", "target-open", "target-stat", "truncate:7", "target-close", "target-open", "target-stat", "truncate:7", "target-close"]);
});

for (const reference of [false, true]) test(`truncate seek retains exact bigint offsets beyond Number precision: reference=${reference}`, async () => {
  const setup = await seekFixture();
  const handle = reference ? setup.reference : setup.target;
  handle.seekEnd = async () => 9007199254740993n;
  const result = await resize([...(reference ? ["-r", "reference"] : []), "-s-9007199254740992", "target"], { fs: setup.fs });
  assert.equal(result.exitCode, 0);
  assert.ok(setup.events.includes("truncate:1"));
});

test("truncate seek target calculates block overflow before querying the end", async () => {
  const setup = await seekFixture();
  const result = await resize(["-o", "-s+9223372036854775807", "target"], { fs: setup.fs });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(setup.events, ["target-open", "target-stat", "target-stat", "target-close"]);
  assert.ok(Buffer.from(result.stderrHex, "hex").toString().includes("overflow in"));
});

test("truncate seek waits for an ignored reference close failure before targets", async () => {
  const setup = await seekFixture();
  const entered = deferred(), gate = deferred();
  setup.reference.release = async () => { setup.events.push("reference-close"); entered.resolve(); await gate.promise; throw false; };
  const execution = resize(["-r", "reference", "target"], { fs: setup.fs });
  await entered.promise;
  const before = [...setup.events];
  gate.resolve();
  assert.equal((await execution).exitCode, 0);
  assert.deepEqual(before, ["reference-stat", "reference-stat", "reference-open", "reference-seek", "reference-close"]);
  assert.deepEqual(setup.events.slice(5), ["target-open", "target-stat", "truncate:7", "target-close"]);
});

test("truncate seek reference preserves the seek diagnostic over ignored close errno", async () => {
  const setup = await seekFixture();
  setup.reference.seekEnd = async () => { throw new FsError("EACCES"); };
  setup.reference.release = async () => { setup.events.push("reference-close"); throw new FsError("EIO"); };
  const result = await resize(["-r", "reference", "target", "new"], { fs: setup.fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "truncate: cannot get the size of 'reference': Permission denied\n");
  assert.deepEqual(setup.events, ["reference-stat", "reference-stat", "reference-open", "reference-close"]);
});

for (const reference of [false, true]) for (const closeFailure of [false, true]) {
  test(`truncate ESPIPE seek diagnostic preserves primary and target continuation: reference=${reference}, closeFailure=${closeFailure}`, async () => {
    const setup = await seekFixture();
    const primary = new FsError("ESPIPE");
    const handle = reference ? setup.reference : setup.target;
    const callbacks: InvocationCleanup[] = [];
    handle.seekEnd = async () => { throw primary; };
    if (closeFailure) handle.release = async () => { setup.events.push("failed-close"); throw new FsError("EIO"); };
    const result = await resize([...(reference ? ["-r", "reference"] : []), "-s+1", "target", "new"], { fs: setup.fs, registerCleanup(cleanup) { callbacks.push(cleanup); } });
    const expected = reference ? "truncate: cannot get the size of 'reference': Illegal seek\n" :
      ["target", "new"].map(name => `truncate: cannot get the size of '${name}': Illegal seek\n${closeFailure ? `truncate: failed to close '${name}': Input/output error\n` : ""}`).join("");
    assert.deepEqual([result.exitCode, result.stdoutHex, result.stderrHex], [1, "", Buffer.from(expected).toString("hex")]);
    await Promise.allSettled(callbacks.map(cleanup => cleanup()));
    await Promise.allSettled(callbacks.map(cleanup => cleanup()));
    assert.equal(setup.events.filter(event => event === "target-open").length, reference ? 0 : 2);
    assert.equal(setup.events.filter(event => event.endsWith("-close")).length, reference ? 1 : 2);
    assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  });
}

for (const reference of [false, true]) for (const reason of [false, null, 0, ""]) {
  test(`truncate ESPIPE seek preserves falsey cancellation ${JSON.stringify(reason)} through close: reference=${reference}`, async () => {
    const setup = await seekFixture();
    const primary = new FsError("ESPIPE");
    const controller = new AbortController();
    const handle = reference ? setup.reference : setup.target;
    const callbacks: InvocationCleanup[] = [];
    let written = 0;
    handle.seekEnd = async () => { controller.abort(reason); throw primary; };
    handle.release = async () => { setup.events.push("failed-close"); throw new FsError("EIO"); };
    await assert.rejects(resize([...(reference ? ["-r", "reference"] : []), "-s+1", "target", "new"], {
      fs: setup.fs, signal: controller.signal, registerCleanup(cleanup) { callbacks.push(cleanup); },
      stderr: { async write(bytes) { written += bytes.length; } },
    }), error => error === reason);
    await Promise.allSettled(callbacks.map(cleanup => cleanup()));
    assert.equal(written, 0);
    assert.equal(setup.events.filter(event => event === "failed-close").length, 1);
    assert.equal(setup.events.filter(event => event === "target-open").length, reference ? 0 : 1);
    assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  });
}

for (const reference of [false, true]) for (const value of [-1n, 1n << 63n, 7, undefined]) {
  test(`truncate seek rejects invalid successful offsets ${String(value)}: reference=${reference}`, async () => {
    const setup = await seekFixture();
    Object.defineProperty(reference ? setup.reference : setup.target, "seekEnd", { value: async () => value });
    const result = await resize([...(reference ? ["-r", "reference"] : []), "-s+1", "target", "new"], { fs: setup.fs });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "truncate: invalid retained end-seek offset\n");
    assert.equal(setup.events.filter(event => event === "target-open").length, reference ? 0 : 1);
    assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  });
}

for (const phase of ["reference-open", "reference-seek", "target-seek"] as const) for (const reason of [false, null, 0, ""]) {
  test(`truncate seek method ${phase} cancellation ${JSON.stringify(reason)} prevents later effects`, async () => {
    const setup = await seekFixture();
    const controller = new AbortController();
    if (phase === "reference-open") { const open = setup.fs.open; setup.fs.open = async (...args) => { const fh = await open(...args); controller.abort(reason); return fh; }; }
    else (phase === "reference-seek" ? setup.reference : setup.target).seekEnd = async () => { controller.abort(reason); return 7n; };
    await assert.rejects(resize([...(phase === "target-seek" ? [] : ["-r", "reference"]), "-s+1", "target", "new"], { fs: setup.fs, signal: controller.signal }), error => error === reason);
    assert.equal(setup.events.filter(event => event.endsWith("-close")).length, 1);
    assert.equal(setup.events.filter(event => event === "target-open").length, phase === "target-seek" ? 1 : 0);
    assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  });
}

for (const failure of [false, null, 0, "", new Error("ignored reference close"), new FsError("EIO")]) {
  test(`truncate seek ignores reference close failure ${String(failure)} before target dispatch`, async () => {
    const setup = await seekFixture();
    const callbacks: InvocationCleanup[] = [];
    setup.reference.release = async () => { setup.events.push("reference-close"); throw failure; };
    const result = await resize(["-r", "reference", "target"], { fs: setup.fs, registerCleanup(cleanup) { callbacks.push(cleanup); } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderrHex, "");
    await Promise.allSettled(callbacks.map(cleanup => cleanup()));
    assert.deepEqual(setup.events, ["reference-stat", "reference-stat", "reference-open", "reference-seek", "reference-close", "target-open", "target-stat", "truncate:7", "target-close"]);
  });
}

for (const reference of [false, true]) for (const failure of [false, null, 0, "", new Error("host seek")]) {
  test(`truncate seek preserves arbitrary primary ${String(failure)} and stops later targets: reference=${reference}`, async () => {
    const setup = await seekFixture();
    const handle = reference ? setup.reference : setup.target;
    handle.seekEnd = async () => { throw failure; };
    handle.release = async () => { setup.events.push("closed"); throw new Error("secondary close"); };
    const callbacks: InvocationCleanup[] = [];
    await assert.rejects(resize([...(reference ? ["-r", "reference"] : []), "-s+1", "target", "new"], { fs: setup.fs, registerCleanup(cleanup) { callbacks.push(cleanup); } }), error => error === failure);
    await Promise.allSettled(callbacks.map(cleanup => cleanup()));
    assert.equal(setup.events.filter(event => event === "target-open").length, reference ? 0 : 1);
    assert.equal(setup.events.filter(event => event === "closed").length, 1);
    assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  });
}

for (const reference of [false, true]) test(`truncate seek reports typed failure without losing GNU target continuation: reference=${reference}`, async () => {
  const setup = await seekFixture();
  const handle = reference ? setup.reference : setup.target;
  handle.seekEnd = async () => { throw new FsError("EACCES"); };
  const result = await resize([...(reference ? ["-r", "reference"] : []), "-s+1", "target", "new"], { fs: setup.fs });
  assert.equal(result.exitCode, 1);
  assert.equal(setup.events.filter(event => event === "target-open").length, reference ? 0 : 2);
  assert.ok(Buffer.from(result.stderrHex, "hex").toString().startsWith(`truncate: cannot get the size of '${reference ? "reference" : "target"}': Permission denied\n`));
});

for (const reference of [false, true]) test(`truncate seek refuses an absent optional method without size fallback: reference=${reference}`, async () => {
  const setup = await seekFixture();
  Object.defineProperty(reference ? setup.reference : setup.target, "seekEnd", { value: undefined });
  const result = await resize([...(reference ? ["-r", "reference"] : []), "-s+1", "target"], { fs: setup.fs });
  assert.equal(result.exitCode, 1);
  assert.ok(Buffer.from(result.stderrHex, "hex").toString().includes("Operation not supported"));
  assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  assert.equal(setup.events.filter(event => event.endsWith("-close")).length, 1);
});

for (const phase of ["reference-open", "reference-seek", "reference-close", "target-seek"] as const) for (const reason of [false, null, 0, ""]) {
  test(`truncate seek drains held ${phase} after cancellation ${JSON.stringify(reason)}`, async () => {
    const setup = await seekFixture();
    const entered = deferred(), gate = deferred();
    const controller = new AbortController();
    const callbacks: InvocationCleanup[] = [];
    if (phase === "reference-open") { const open = setup.fs.open; setup.fs.open = async (...args) => { const fh = await open(...args); entered.resolve(); await gate.promise; return fh; }; }
    else if (phase === "reference-close") setup.reference.release = async () => { setup.events.push("reference-close"); entered.resolve(); await gate.promise; throw new Error("ignored close"); };
    else (phase === "reference-seek" ? setup.reference : setup.target).seekEnd = async () => { entered.resolve(); await gate.promise; return 7n; };
    let settled = false, drained = false;
    const execution = resize([...(phase === "target-seek" ? [] : ["-r", "reference"]), "-s+1", "target", "new"], { fs: setup.fs, signal: controller.signal, registerCleanup(cleanup) { callbacks.push(cleanup); } }).then(result => { settled = true; return { result }; }, error => { settled = true; return { error }; });
    assert.equal(await Promise.race([entered.promise.then(() => true), execution.then(() => false)]), true, "retained phase must be admitted");
    controller.abort(reason);
    const retirement = Promise.allSettled(callbacks.map(cleanup => cleanup())).then(() => { drained = true; });
    await new Promise(resolve => setImmediate(resolve));
    const before = { settled, drained, closes: setup.events.filter(event => event.endsWith("-close")).length };
    gate.resolve();
    assert.deepEqual(await execution, { error: reason });
    await retirement;
    assert.deepEqual(before, { settled: false, drained: false, closes: phase === "reference-close" ? 1 : 0 });
    assert.equal(setup.events.filter(event => event.endsWith("-close")).length, 1);
    assert.equal(setup.events.filter(event => event === "target-open").length, phase === "target-seek" ? 1 : 0);
    assert.equal(setup.events.some(event => event.startsWith("truncate:")), false);
  });
}


test("truncate regular reference snapshots lookup metadata without read admission", async () => {
  const setup = await fixture();
  const open = setup.fs.open;
  let reads = 0;
  setup.fs.open = async (ino, options) => { if (options?.access === "read") reads++; return open(ino, options); };
  const result = await resize(["-r", "reference", "target"], { fs: setup.fs });
  assert.equal(result.exitCode, 0);
  assert.equal(reads, 0);
  assert.equal((await statFusePath(setup.memory, "/work/target")).size, 7n);
});
interface ExtraCase {
  name: string; argvHex: string[]; locale: string; stdoutHex: string; stderrHex: string; exitCode: number; newSize: number | null; seekGap: boolean;
}
const extra = (JSON.parse(readFileSync(new URL("./truncate-extra.snapshot.json", import.meta.url), "utf8")) as { cases: ExtraCase[] }).cases;
for (const entry of extra) {
  const unsupportedReference = entry.argvHex[0] === "2d72" && ["ff", "27ff", "eda080", "e280"].includes(entry.argvHex[1]!);
  test(`truncate ${unsupportedReference ? "documented UTF8 path gap" : "GNU 8.30 raw/nonregular custom handles"} ${entry.name}`, async () => {
    const argumentValues = createCommandArguments(entry.argvHex.map(value => shellValueFromBytes(Buffer.from(value, "hex"))));
    const setup = await fixture();
    if (entry.name.startsWith("nonregular")) setup.fs = createDeviceFuseFileSystem(setup.fs);
    const result = await resize(argumentValues.args, { argumentValues, fs: setup.fs, env: { LC_ALL: entry.locale } });
    if (unsupportedReference) {
      // Preserve the native byte-path snapshot; this filesystem accepts UTF8 paths only.
      const native = Buffer.from(entry.stderrHex, "hex");
      const missing = Buffer.from("No such file or directory\n");
      assert.deepEqual(native.subarray(native.length - missing.length), missing);
      const expected = Buffer.concat([native.subarray(0, native.length - missing.length), Buffer.from("Operation not supported\n")]);
      assert.deepEqual({ exitCode: result.exitCode, stdoutHex: result.stdoutHex, stderrHex: result.stderrHex },
        { exitCode: 1, stdoutHex: "", stderrHex: expected.toString("hex") });
      await assert.rejects(statFusePath(setup.memory, "/work/new"), { code: "ENOENT" });
    } else {
      assert.deepEqual({ exitCode: result.exitCode, stdoutHex: result.stdoutHex, stderrHex: result.stderrHex }, { exitCode: entry.exitCode, stdoutHex: entry.stdoutHex, stderrHex: entry.stderrHex });
      let size: number | null = null;
      try { size = Number((await statFusePath(setup.memory, "/work/new")).size); } catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
      assert.equal(size, entry.newSize);
    }
  });
}


for (const noCreate of [false, true]) test(`truncate native creation intent: noCreate=${noCreate}`, async () => {
  const setup = await fixture();
  const create = setup.fs.create!;
  let creations = 0;
  setup.fs.create = async (...args) => { creations++; return create(...args); };
  assert.equal((await resize([...(noCreate ? ["-c"] : []), "-s1", "target", "new"], { fs: setup.fs })).exitCode, 0);
  assert.equal(creations, noCreate ? 0 : 1);
  assert.equal((await statFusePath(setup.memory, "/work/target")).size, 1n);
  if (noCreate) await assert.rejects(statFusePath(setup.memory, "/work/new"), { code: "ENOENT" });
  else assert.equal((await statFusePath(setup.memory, "/work/new")).size, 1n);
});

for (const mutation of ["missing", "readonly"] as const) test(`truncate native ${mutation} mutation admission preserves namespace`, async () => {
  const setup = await fixture();
  if (mutation === "missing") delete setup.fs.setattr;
  else setup.fs.create = async () => { throw new FsError("EROFS"); };
  const result = await resize(["-s1", "new"], { fs: setup.fs });
  assert.equal(result.exitCode, 1);
  assert.match(Buffer.from(result.stderrHex, "hex").toString(), mutation === "missing" ? /Operation not supported/ : /Read-only file system/);
  await assert.rejects(statFusePath(setup.memory, "/work/new"), { code: "ENOENT" });
});

for (const option of ["--help", "--version"]) test(`truncate Shell ${option} needs no mutation support`, async () => {
  const setup = await fixture();
  delete setup.fs.setattr;
  setup.fs.open = async () => { throw new Error("information must not open files"); };
  const shell = new Shell({ fs: setup.fs }).register(truncateCommand());
  try {
    const result = await shell.exec(`truncate ${option}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith(option === "--help" ? "Usage: truncate OPTION... FILE...\n" : "truncate (virtual-bash)\n"));
  } finally { await shell.dispose(); }
});

for (const kind of ["duplicate", "failed", "no-create"] as const) test(`truncate native entry budget counts ${kind} target attempts`, async () => {
  const setup = await fixture();
  const lookup = setup.fs.lookup, open = setup.fs.open;
  let targetLookups = 0, referenceLookups = 0;
  setup.fs.lookup = async (...args) => {
    const name = new TextDecoder().decode(args[1]);
    if (name === "reference") referenceLookups++;
    if (name === "target" || name === "absent") targetLookups++;
    return lookup(...args);
  };
  if (kind === "failed") setup.fs.open = async () => { throw new FsError("EACCES"); };
  else setup.fs.open = open;
  const target = kind === "no-create" ? "absent" : "target";
  const result = await resize([...(kind === "no-create" ? ["-c"] : []), "-r", "reference", target, target], { fs: setup.fs }, { limits: { maxEntries: 1 } });
  assert.equal(result.exitCode, 1);
  assert.ok(Buffer.from(result.stderrHex, "hex").toString().endsWith("truncate: entry limit exceeded\n"));
  assert.equal(targetLookups, 1);
  assert.equal(referenceLookups, 1);
  assert.equal((await statFusePath(setup.memory, "/work/target")).size, BigInt(kind === "duplicate" ? 7 : 6));
  await assert.rejects(statFusePath(setup.memory, "/work/absent"), { code: "ENOENT" });
});

for (const phase of ["lookup", "open", "getattr", "setattr", "release"] as const) for (const reason of [false, null, 0, ""]) {
  test(`truncate native ${phase} drains admitted work after cancellation ${JSON.stringify(reason)}`, async () => {
    const setup = await fixture();
    const native = { ...setup.fs };
    const entered = deferred(), gate = deferred();
    const controller = new AbortController(), callbacks: InvocationCleanup[] = [];
    let closes = 0, opens = 0, stats = 0;
    setup.fs.lookup = async (...args) => {
      const entry = await native.lookup(...args);
      if (phase === "lookup" && new TextDecoder().decode(args[1]) === "target") { entered.resolve(); await gate.promise; }
      return entry;
    };
    setup.fs.open = async (...args) => {
      const fh = await native.open(...args); opens++;
      if (phase === "open") { entered.resolve(); await gate.promise; }
      return fh;
    };
    setup.fs.getattr = async (...args) => {
      const stat = await native.getattr(...args);
      if (args[1] && ++stats === 2 && phase === "getattr") { entered.resolve(); await gate.promise; }
      return stat;
    };
    setup.fs.setattr = async (...args) => {
      const result = await native.setattr!(...args);
      if (phase === "setattr") { entered.resolve(); await gate.promise; }
      return result;
    };
    setup.fs.release = async (...args) => {
      closes++; await native.release(...args);
      if (phase === "release") { entered.resolve(); await gate.promise; }
    };
    let settled = false, drained = false;
    const pending = resize(["-s+1", "target", "new"], { fs: setup.fs, signal: controller.signal, registerCleanup(cleanup) { callbacks.push(cleanup); } });
    const outcome = pending.then(result => { settled = true; return { result }; }, error => { settled = true; return { error }; });
    assert.equal(await Promise.race([entered.promise.then(() => true), outcome.then(() => false)]), true);
    controller.abort(reason);
    const retirement = Promise.allSettled(callbacks.map(cleanup => cleanup())).then(() => { drained = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false); assert.equal(drained, false);
    gate.resolve();
    assert.deepEqual(await outcome, { error: reason });
    await retirement;
    assert.equal(closes, opens);
    assert.equal(opens, phase === "lookup" ? 0 : 1);
    await assert.rejects(statFusePath(setup.memory, "/work/new"), { code: "ENOENT" });
  });
}

for (const phase of ["getattr", "setattr"] as const) for (const reason of [false, null, 0, ""]) {
  test(`truncate preserves native ${phase} falsey primary ${JSON.stringify(reason)} over cleanup failure`, async () => {
    const setup = await fixture();
    const native = { ...setup.fs };
    let stats = 0, closes = 0;
    setup.fs.getattr = async (...args) => {
      if (args[1] && ++stats === 2 && phase === "getattr") throw reason;
      return native.getattr(...args);
    };
    setup.fs.setattr = async () => { throw reason; };
    setup.fs.release = async (...args) => { closes++; await native.release(...args); throw new Error("secondary close"); };
    await assert.rejects(resize(["-s+1", "target", "new"], { fs: setup.fs }), error => error === reason);
    assert.equal(closes, 1);
    await assert.rejects(statFusePath(setup.memory, "/work/new"), { code: "ENOENT" });
  });
}

test("truncate diagnosed native release failures are not replayed by registered cleanup", async () => {
  const setup = await fixture(), callbacks: InvocationCleanup[] = [];
  const release = setup.fs.release;
  let closes = 0;
  setup.fs.release = async (...args) => { closes++; await release(...args); throw new FsError("EIO"); };
  const result = await resize(["-s1", "target", "target"], { fs: setup.fs, registerCleanup(cleanup) { callbacks.push(cleanup); } });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "truncate: failed to close 'target': Input/output error\n".repeat(2));
  await Promise.all(callbacks.map(cleanup => cleanup()));
  await Promise.all(callbacks.map(cleanup => cleanup()));
  assert.equal(closes, 2);
});

for (const hint of [undefined, 0n, -1n]) test(`truncate native block metadata must be observed and positive: ${hint}`, async () => {
  const setup = await fixture();
  const getattr = setup.fs.getattr;
  setup.fs.getattr = async (...args) => {
    const { ioBlockSize: ignoredIo, preferredIoBlockSize: ignoredPreferred, ...stat } = await getattr(...args);
    return { ...stat, ...(hint === undefined ? {} : { ioBlockSize: hint }) };
  };
  const result = await resize(["-o", "-s1", "new"], { fs: setup.fs });
  assert.equal(result.exitCode, 1);
  assert.match(Buffer.from(result.stderrHex, "hex").toString(), /I\/O block size.*Operation not supported/);
  assert.equal((await statFusePath(setup.memory, "/work/new")).size, 0n);
});

test("truncate preserves bigint file sizes and requested sizes beyond Number precision", async () => {
  const setup = await fixture();
  const getattr = setup.fs.getattr;
  const sizes: bigint[] = [];
  setup.fs.getattr = async (...args) => ({ ...await getattr(...args), size: 9007199254740993n });
  setup.fs.setattr = async (ino, changes, fh, options) => { sizes.push(changes.size!); return getattr(ino, fh, options); };
  assert.equal((await resize(["-s+1", "target"], { fs: setup.fs })).exitCode, 0);
  assert.equal((await resize(["-s/3", "target"], { fs: setup.fs })).exitCode, 0);
  assert.deepEqual(sizes, [9007199254740994n, 9007199254740993n]);
});

test("truncate retained acquisition survives rename and uses the retained block hint", async () => {
  const setup = await fixture();
  const open = setup.fs.open, getattr = setup.fs.getattr;
  setup.fs.open = async (...args) => {
    const fh = await open(...args);
    await renameFusePath(setup.memory, "/work/target", "/work/old");
    await writeFuseFile(setup.memory, "/work/target", new TextEncoder().encode("replacement"));
    return fh;
  };
  setup.fs.getattr = async (...args) => ({ ...await getattr(...args), ioBlockSize: 3n });
  assert.equal((await resize(["-o", "-s+1", "target"], { fs: setup.fs })).exitCode, 0);
  assert.equal((await statFusePath(setup.memory, "/work/old")).size, 9n);
  assert.equal(new TextDecoder().decode(await readFuseFile(setup.memory, "/work/target")), "replacement");
});
