import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createNodeRegexProvider } from "../../../src/commands/regex-execution/client.js";
import { setTimeout as delay } from "node:timers/promises";
import { createSearchCommands } from "../../../src/commands/search/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { FsError, toByteSource, type CommandContext } from "../../../src/contracts/index.js";

for (const blocked of ["stdin", "stdout", "stderr", "read"] as const) test(`cancellation releases stalled ${blocked}`, async () => {
  const controller = new AbortController();
  const reason = new Error(`abort ${blocked}`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Buffer.from("foo\n"));
  let rejectLate: ((error: Error) => void) | undefined;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const stalled = () => { started(); return new Promise<never>((_resolve, reject) => { rejectLate = reject; }); };
  let returned = false;
  const input = { [Symbol.asyncIterator]() { return { next: stalled, return: async () => { returned = true; return { done: true as const, value: undefined }; } }; } };
  const errors: unknown[] = [];
  const observe = (error: unknown) => { errors.push(error); };
  process.on("unhandledRejection", observe);
  const context: CommandContext = {
    command: "rg", args: blocked === "stderr" ? ["--invalid"] : ["foo", blocked === "read" ? "/file" : "-"],
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: blocked === "stdin" ? input : toByteSource("foo\n"), stdinIsDefault: false,
    stdout: { write: blocked === "stdout" ? stalled : async () => {} },
    stderr: { write: blocked === "stderr" ? stalled : async () => {} },
  };
  if (blocked === "read") {
    fs.read = async () => stalled();
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { returned = true; await release(...args); };
  }
  try {
    const execution = createSearchCommands({ regexExecutor: createNodeRegexProvider() })[0]!.execute(context);
    await waiting;
    controller.abort(reason);
    if (blocked === "read") rejectLate!(new Error("late host failure"));
    await assert.rejects(Promise.resolve(execution), error => error === reason);
    if (blocked !== "read") rejectLate!(new Error("late host failure"));
    await delay(20);
    assert.deepEqual(errors, []);
    if (blocked === "stdin" || blocked === "read") assert.equal(returned, true);
  } finally { process.off("unhandledRejection", observe); }
});

test("quiet closes a matching source before a stalled second read", async () => {
  let reads = 0;
  let returned = false;
  const stdin = { [Symbol.asyncIterator]() { return {
    async next() { if (++reads === 1) return { done: false as const, value: Buffer.from("foo\n") }; return new Promise<never>(() => {}); },
    async return() { returned = true; return { done: true as const, value: undefined }; },
  }; } };
  const result = await createSearchCommands({ regexExecutor: createNodeRegexProvider() })[0]!.execute({
    command: "rg", args: ["-q", "foo", "-"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin, stdinIsDefault: false,
    stdout: { async write() { assert.fail("quiet stdout"); } }, stderr: { async write() { assert.fail("quiet stderr"); } },
  });
  assert.equal(result.exitCode, 0); assert.equal(reads, 1); assert.equal(returned, true);
});

test("EPIPE stops traversal without later reads, writes or diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("foo\n")); await writeFuseFile(fs, "/b", Buffer.from("foo\n"));
  const original = fs.open.bind(fs);
  let opened = 0;
  fs.open = (...args) => { opened++; return original(...args); };
  let writes = 0;
  const result = await createSearchCommands({ regexExecutor: createNodeRegexProvider() })[0]!.execute({
    command: "rg", args: ["foo", "a", "b"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdinIsDefault: true,
    stdout: { async write() { writes++; throw new FsError("EPIPE", { syscall: "write" }); } },
    stderr: { async write() { assert.fail("EPIPE diagnostic"); } },
  });
  assert.equal(result.exitCode, 0); assert.equal(opened, 1); assert.equal(writes, 1);
});

test("EPIPE cleanup never waits for an uncooperative source return", async () => {
  let returned = false;
  const source = { [Symbol.asyncIterator]() { return {
    async next() { return { done: false as const, value: Buffer.from("foo\n") }; },
    return() { returned = true; return new Promise<never>(() => {}); },
  }; } };
  const result = await createSearchCommands({ regexExecutor: createNodeRegexProvider() })[0]!.execute({
    command: "rg", args: ["-a", "foo", "-"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: source, stdinIsDefault: false,
    stdout: { async write() { throw new FsError("EPIPE"); } },
    stderr: { async write() { assert.fail("EPIPE diagnostic"); } },
  });
  assert.equal(result.exitCode, 0); assert.equal(returned, true);
});

test("cancellation wins a racing stdout EPIPE", async () => {
  const controller = new AbortController(); const reason = new Error("cancel before EPIPE");
  await assert.rejects(Promise.resolve(createSearchCommands({ regexExecutor: createNodeRegexProvider() })[0]!.execute({
    command: "rg", args: ["foo", "-"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: toByteSource("foo\n"), stdinIsDefault: false,
    stdout: { async write() { controller.abort(reason); throw new FsError("EPIPE"); } },
    stderr: { async write() { assert.fail("cancel diagnostic"); } },
  })), error => error === reason);
});

test("metadata-selected stdin yields during endless empty chunks", async () => {
  const controller = new AbortController(); const reason = new Error("cancel empty chunks");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/patterns", Buffer.from("foo\n"));
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { await delay(1); return read(...args); };
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stdin = (async function* () {
    try {
      timer = setTimeout(() => controller.abort(reason), 30);
      while (true) yield new Uint8Array();
    } finally { closed = true; }
  })();
  try {
    await assert.rejects(Promise.resolve(createSearchCommands({ regexExecutor: createNodeRegexProvider() })[0]!.execute({
      command: "rg", args: ["-f", "/patterns"], cwd: "/", env: {}, fs, signal: controller.signal, stdin, stdinIsDefault: false,
      stdout: { async write() { assert.fail("empty stdout"); } }, stderr: { async write() { assert.fail("empty stderr"); } },
    })), error => error === reason);
    assert.equal(closed, true);
  } finally { clearTimeout(timer); }
});
