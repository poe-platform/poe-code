import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell, agentCommands, createAgentCommands, createMemoryFuseFileSystem, FsError, toByteSource, type ByteSource, type CommandContext } from "../../../src/index.js";
import { createStreamFormatCommands, streamFormatCommands, type StreamFormatCommandsOptions } from "../../../src/commands/stream-format/index.js";
import { shell } from "../stream-format/helpers.js";

function context(name: string, args: readonly string[], stdin: ByteSource, overrides: Partial<CommandContext> = {}): CommandContext {
  return { command: name, args, stdin, stdout: { async write() {} }, stderr: { async write() {} }, cwd: "/", env: { LC_ALL: "C" }, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, ...overrides };
}

function definition(name: string, options: StreamFormatCommandsOptions = {}) {
  const command = createStreamFormatCommands(options).find(candidate => candidate.name === name);
  assert.ok(command);
  return command;
}

test("default factory matches plugin registration and standalone formatting installs exactly four without split", async () => {
  const instance = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  const names = createAgentCommands().map(command => command.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of ["curl", "safejs", "node", "npm", "npx"]) {
    const result = await instance.exec(`${name}`);
    assert.equal(result.exitCode, 127);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `shell: line 1: ${name}: command not found\n`);
  }
  assert.deepEqual(instance.commands.list().map(command => command.name).sort(), [...names].sort());
  for (const name of ["trash-put", "trash-list", "trash-restore"]) assert.equal(instance.commands.has(name), true);
  for (const name of ["lzma", "unlzma", "lzcat"]) assert.equal(instance.commands.has(name), true);
  for (const name of ["seq", "nl", "rev", "unexpand", "split", "xq", "xmllint", "mdq"]) assert.equal(instance.commands.has(name), true);
  assert.equal((await instance.exec("seq 1")).exitCode, 0);
  assert.deepEqual(createStreamFormatCommands().map(command => command.name), ["seq", "nl", "rev", "unexpand"]);
  await instance.dispose();
  const standalone = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(streamFormatCommands());
  try {
    assert.equal((await standalone.exec("seq 1")).exitCode, 0);
    assert.equal(standalone.commands.list().length, 4);
    assert.equal(standalone.commands.has("split"), false);
  } finally { await standalone.dispose(); }
});

test("collision preflight does not partially register; replacement is intentional", async () => {
  const instance = new Shell({ fs: (createMemoryFuseFileSystem()) }).register({ name: "rev", execute: () => ({ exitCode: 7 }) });
  instance.use(streamFormatCommands());
  await assert.rejects(instance.exec("seq 1"), /Command already registered: rev/);
  assert.equal(instance.commands.has("seq"), false);
  assert.equal(instance.commands.list().length, 1);
  await instance.dispose();
  const replacement = new Shell({ fs: (createMemoryFuseFileSystem()) }).register({ name: "rev", execute: () => ({ exitCode: 7 }) }).use(streamFormatCommands({ replace: true }));
  assert.equal((await replacement.exec("rev", { stdin: "ab" })).stdout, "ba");
  await replacement.dispose();
});

test("limits reject invalid typed values rather than treating them as unlimited", () => {
  for (const maxInputBytes of [0, -1, NaN, 1.5]) assert.throws(() => createStreamFormatCommands({ limits: { maxInputBytes } }), RangeError);
  assert.doesNotThrow(() => createStreamFormatCommands({ limits: { maxInputBytes: Infinity } }));
});

for (const name of ["seq", "nl", "rev", "unexpand"]) {
  test(`${name} awaits sinks, does not pull ahead, and owns published chunks`, async () => {
    let inputReads = 0, writes = 0;
    const retained: Uint8Array[] = [], copies: Uint8Array[] = [];
    let entered!: () => void, release!: () => void;
    const blocked = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const input = (async function* () {
      const bytes = new Uint8Array(12);
      for (const text of ["        ab\n", "        xy\n"]) {
        bytes.fill(0); bytes.set(Buffer.from(text)); inputReads++;
        yield bytes.subarray(0, text.length);
      }
    })();
    const stdout = { async write(bytes: Uint8Array) {
      retained.push(bytes); copies.push(new Uint8Array(bytes));
      if (++writes === 1) { entered(); await gate; }
    } };
    const execution = definition(name, { limits: { maxChunkBytes: 16 } }).execute(context(name, name === "seq" ? ["1", "4"] : [], input, { stdout }));
    await blocked;
    assert.equal(writes, 1);
    assert.equal(inputReads, name === "seq" ? 0 : 1);
    release();
    assert.equal((await execution).exitCode, 0);
    assert.deepEqual(retained.map(bytes => [...bytes]), copies.map(bytes => [...bytes]));
    for (const bytes of retained) assert.ok(bytes.length <= 16);
  });

  test(`${name} cancellation propagates an errno-shaped reason through blocked sink`, async () => {
    const controller = new AbortController();
    const reason = new FsError("EACCES", { message: "cancelled host operation" });
    let rejectSink!: (error: Error) => void;
    const rejection = new Promise<void>((_resolve, reject) => { rejectSink = reject; });
    const execution = definition(name).execute(context(name, name === "seq" ? ["5"] : [], toByteSource("        ab\n"), {
      signal: controller.signal, stdout: { write() { controller.abort(reason); return rejection; } },
    }));
    await assert.rejects(Promise.resolve(execution), error => error === reason);
    rejectSink(new Error("late host rejection"));
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  test(`${name} sink failure does not keep consuming input`, async () => {
    let reads = 0;
    const errors: Uint8Array[] = [];
    const stdin = (async function* () { for (let index = 0; index < 10; index++) { reads++; yield Buffer.from("        x\n"); } })();
    const result = await definition(name).execute(context(name, name === "seq" ? ["100"] : [], stdin, {
      stdout: { async write() { throw new FsError("EPIPE"); } }, stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
    }));
    assert.equal(result.exitCode, 141);
    assert.ok(reads <= 1);
    assert.equal(Buffer.concat(errors).toString(), "");
  });
}

test("native reads receive cancellation and drain their late rejection", async () => {
  const controller = new AbortController();
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/input", Buffer.from("abc\n"));
  const fs = base;
  let suppliedSignal: AbortSignal | undefined;
  let rejectRead!: (error: Error) => void;
  let entered!: () => void;
  const admitted = new Promise<void>(resolve => { entered = resolve; });
  const stalled = new Promise<Uint8Array>((_resolve, reject) => { rejectRead = reject; });
  fs.read = async (_ino, _fh, _offset, _size, options) => { suppliedSignal = options?.signal; entered(); return stalled; };
  let settled = false, releases = 0;
  const release = fs.release;
  fs.release = async (...args) => { releases++; await release(...args); };
  const running = Promise.resolve(definition("rev").execute(context("rev", ["/input"], toByteSource(""), { fs, signal: controller.signal })));
  const rejected = assert.rejects(running, /host read cancelled/);
  void running.then(() => { settled = true; }, () => { settled = true; });
  await admitted;
  controller.abort(new Error("host read cancelled"));
  await new Promise<void>(resolve => setImmediate(resolve));
  const before = { settled, releases };
  rejectRead(new Error("late read failure"));
  await rejected;
  assert.deepEqual(before, { settled: false, releases: 0 });
  assert.equal(releases, 1);
  assert.ok(suppliedSignal?.aborted);
});

test("real Shell pipes, files, invoke middleware, and shared output budget", async () => {
  const instance = shell();
  const seen: string[] = [];
  instance.use(async (ctx, next) => { seen.push(ctx.command); return next(); });
  const result = await instance.exec("seq -w 8 12 | rev | nl -ba -w2 -s: > /numbers; cat /numbers | rev | rev");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, " 1:80\n 2:90\n 3:01\n 4:11\n 5:21\n");
  assert.ok(seen.includes("seq") && seen.includes("nl") && seen.includes("rev"));
  instance.register({ name: "forward", async execute(ctx) {
    assert.ok(ctx.invoke);
    return ctx.invoke("rev", [], { env: { LC_ALL: "C" }, replaceEnv: true });
  } });
  assert.equal((await instance.exec("forward", { stdin: "abc\n" })).stdout, "cba\n");
  await assert.rejects(instance.exec("seq 100 | rev", { limits: { maxOutputBytes: 8 } }), /maxOutputBytes/);
  await instance.dispose();
});

test("long records and explicit UTF-8 split chunks stay byte faithful", async () => {
  const instance = shell({}, { LC_ALL: "en_US.UTF-8" });
  const payload = Buffer.from("é🙂".repeat(8192) + "\n");
  const stdin = (async function* () { for (let offset = 0; offset < payload.length; offset += 7) yield payload.subarray(offset, offset + 7); })();
  const result = await instance.exec("rev | rev", { stdin });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.from(result.stdoutBytes), payload);
  await instance.dispose();
});

test("timer cancellation stops bounded ongoing work", async () => {
  const instance = shell();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timer cancelled")), 5);
  try {
    await assert.rejects(instance.exec("seq 100000000", { signal: controller.signal }), /timer cancelled/);
  } finally { clearTimeout(timer); await instance.dispose(); }
});
