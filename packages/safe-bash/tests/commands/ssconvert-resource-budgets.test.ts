import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSsconvertCommand, ssconvertCommands } from "../../src/commands/ssconvert/index.js";
import type { Codec } from "safe-bash-command-ssconvert";

const codec: Codec = { id: "original", description: "Original resource fixture", extensions: ["fixture"],
  probeContent: () => true,
  async read(bytes) { assert.deepEqual([...bytes], [1, 2]); return { sheets: [{ id: "s", name: "S", cells: [] }] }; },
  async write() { return new Uint8Array([3, 4]); } };
test("ssconvert bounds empty input chunks before import and namespace acquisition", async () => {
  const fs = createMemoryFuseFileSystem();
  let retired = false, imports = 0;
  const errors: string[] = [];
  const result = await createSsconvertCommand({ codecs: [{ ...codec,
    async read() { imports++; return { sheets: [] }; } }],
    io: { adapters: { fixture: {
      async read() { return (async function* () {
        try {
          for (let index = 0; index < 5; index++) yield new Uint8Array();
          yield new Uint8Array([1, 2]);
        } finally { await Promise.resolve(); retired = true; }
      })(); },
      async write() { throw new Error("output before input admission"); }
    } } },
    limits: { inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 10, workbookWork: 4 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }).execute({
    command: "ssconvert", args: ["fixture://input", "/output.fixture"], fs: fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdinIsDefault: false,
    stdin: (async function* () {})(),
    stdout: { async write() { throw new Error("output before input admission"); } },
    stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(errors, ["ssconvert input chunks limit exceeded\n"]);
  assert.equal(retired, true); assert.equal(imports, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("ssconvert consumes native reads and preserves reused chunks and parent state", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.fixture", new Uint8Array([1, 2]));
  const core = fs;
  const input = await core.lookup(core.root, new TextEncoder().encode("input.fixture"));
  const read = core.read.bind(core);
  const events: string[] = [], chunk = new Uint8Array(1);
  core.read = async (ino, handle, offset, size, options) => {
    if (ino !== input.ino) return read(ino, handle, offset, size, options);
    assert.ok(options?.signal);
    if (offset >= 2n) return new Uint8Array();
    events.push("read"); chunk[0] = Number(offset) + 1;
    return chunk;
  };
  const publish = core.publish!.bind(core);
  core.publish = async (parent, name, source, options) => {
    assert.ok(options.signal); events.push("publish");
    const bytes: number[] = []; for await (const piece of source) bytes.push(...piece);
    assert.deepEqual(bytes, [3, 4]);
    return publish(parent, name, (async function* () { yield new Uint8Array(bytes); })(), options);
  };
  const shell = new Shell({ fs: core, env: { KEEP: "parent" } }).use(ssconvertCommands({ codecs: [codec],
    limits: { inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 10 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }));
  for (const command of basicCommands()) shell.register(command);
  try {
    const result = await shell.exec("ssconvert /input.fixture /output.fixture");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(events.filter(event => event === "read").length >= 2);
    assert.equal(events.at(-1), "publish");
    assert.equal((await shell.exec("echo $KEEP")).stdout, "parent\n");
  } finally { await core.forget(input.ino, 1); await shell.dispose(); }
});

test("ssconvert input refusal releases native input before import or publication", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.fixture", new Uint8Array([1, 2]));
  const core = fs, release = core.release.bind(core);
  let returned = 0, imports = 0, writes = 0;
  core.release = async (...args) => { returned++; await release(...args); };
  core.publish = async () => { writes++; throw new Error("publication before input admission"); };
  const shell = new Shell({ fs: core }).use(ssconvertCommands({ codecs: [{ ...codec,
    async read() { imports++; return { sheets: [] }; } }],
    limits: { inputBytes: 1, outputBytes: 100, cells: 10, sheets: 2, operations: 10 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }));
  try {
    const result = await shell.exec("ssconvert /input.fixture /output.fixture");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "ssconvert input bytes limit exceeded\n");
    assert.equal(returned, 1); assert.equal(imports, 0); assert.equal(writes, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input.fixture"]);
  } finally { await shell.dispose(); }
});

test("ssconvert root abort drains cooperative native read cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.fixture", new Uint8Array([1, 2]));
  const core = fs, release = core.release.bind(core);
  const abort = new AbortController();
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const events: string[] = [];
  core.read = async (_ino, _handle, _offset, _size, options) => {
    const signal = options!.signal!;
    start();
    await new Promise<void>((_resolve, reject) => {
      signal.addEventListener("abort", () => { events.push("read-abort"); reject(signal.reason); }, { once: true });
    });
    throw new Error("unreachable");
  };
  core.release = async (...args) => { events.push("release"); await release(...args); events.push("settled"); };
  const shell = new Shell({ fs: core }).use(ssconvertCommands({ codecs: [codec],
    limits: { inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 10 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }));
  try {
    const running = shell.exec("ssconvert /input.fixture /output.fixture", { signal: abort.signal });
    await started;
    const reason = new Error("original host cancellation");
    abort.abort(reason);
    await assert.rejects(running, error => error === reason);
    assert.deepEqual(events, ["read-abort", "release", "settled"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input.fixture"]);
  } finally { await shell.dispose(); }
});

test("ssconvert refuses argument copies before materializing owned argv bytes", async () => {
  const { createCommandArguments } = await import("../../src/contracts/command.js");
  const { createSsconvertCommand } = await import("../../src/commands/ssconvert/index.js");
  let copying = false;
  const args = createCommandArguments(["--help"], { assertOpen() {}, reserve() {
    if (copying) throw new Error("argv bytes allocated before admission");
    return { commit() {}, release() {} };
  } });
  copying = true;
  const errors: string[] = [];
  const result = await createSsconvertCommand({ codecs: [codec],
    limits: { argumentBytes: 5, inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 10 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }).execute({ command: "ssconvert", args: args.args,
      argumentValues: args, fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { throw new Error("terminal output forbidden"); } },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(errors, ["ssconvert argument bytes limit exceeded\n"]);
});

test("ssconvert streaming read failures retain native I/O diagnostics", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(ssconvertCommands({ codecs: [codec],
    limits: { inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 10 },
    environment: { env: {}, locale: "C", timezone: "UTC" } }));
  try {
    const result = await shell.exec("ssconvert /missing.fixture /output.fixture");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "E /missing.fixture: No such file or directory\n");
  } finally { await shell.dispose(); }
});
