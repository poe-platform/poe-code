import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { structuredCommands } from "../../../src/commands/structured/index.js";
import { FsError, type ByteSource, type ByteSink } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";
import { run } from "./helpers.js";

function pendingSource(first?: string) {
  let reads = 0; let closed = false;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { reads++; if (reads === 1 && first !== undefined) return { done: false as const, value: Buffer.from(first) }; return new Promise<IteratorResult<Uint8Array>>(() => {}); },
    async return() { closed = true; return { done: true as const, value: undefined }; },
  }; } };
  return { source, reads: () => reads, closed: () => closed };
}

test("non-slurp emits before EOF and honors output backpressure", { timeout: 2000 }, async () => {
  const controller = new AbortController(); const reason = new Error("done");
  const input = pendingSource('{"a":1}');
  let emitted!: () => void; const outputReady = new Promise<void>(resolve => { emitted = resolve; });
  const stdout: ByteSink = { async write(chunk) { assert.equal(Buffer.from(chunk).toString(), '{"a":1}\n'); emitted(); await new Promise<void>(() => {}); } };
  const running = run(["-c", "."], input.source, {}, { signal: controller.signal, stdout });
  const rejection = assert.rejects(running, error => error === reason);
  await outputReady; assert.equal(input.reads(), 1); controller.abort(reason); await rejection;
  assert.equal(input.closed(), true);
});

test("cancelled jq output remains stable until the pending sink releases its bytes", { timeout: 2000 }, async () => {
  const controller = new AbortController(); const reason = new Error("abort borrowed output");
  let emitted!: () => void; const outputReady = new Promise<void>(resolve => { emitted = resolve; });
  let release!: () => void; const pendingWrite = new Promise<void>(resolve => { release = resolve; });
  let borrowed!: Uint8Array;
  const running = run(["-c", "."], '{"a":1}\n', {}, {
    signal: controller.signal,
    stdout: { write(chunk) { borrowed = chunk; emitted(); return pendingWrite; } },
  });
  const rejection = assert.rejects(running, error => error === reason);
  try {
    await outputReady;
    assert.equal(Buffer.from(borrowed).toString(), '{"a":1}\n');
    controller.abort(reason); await rejection;
    const next = await run(["-c", "."], '{"b":2}\n');
    assert.equal(next.exitCode, 0, next.stderr);
    assert.equal(next.stdout, '{"b":2}\n');
    assert.equal(Buffer.from(borrowed).toString(), '{"a":1}\n');
  } finally { release(); }
});

test("slurp and exit-status wait for EOF rather than stopping at false", { timeout: 2000 }, async () => {
  for (const args of [["-sc", "."], ["-ec", "."]]) {
    const controller = new AbortController(); const reason = new Error("stop waiting");
    const input = pendingSource("false\n"); let output = "";
    const running = run(args, input.source, {}, { signal: controller.signal, stdout: { async write(chunk) { output += Buffer.from(chunk).toString(); } } });
    const rejection = assert.rejects(running, error => error === reason);
    await delay(10); assert.equal(input.reads(), 2); assert.equal(output, args[0] === "-sc" ? "" : "false\n");
    controller.abort(reason); await rejection; assert.equal(input.closed(), true);
  }
});

test("cancellation interrupts pending stdin and observes late source rejection", { timeout: 2000 }, async () => {
  const controller = new AbortController(); const reason = new Error("abort input");
  let rejectRead!: (error: Error) => void; let returned = false;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { return new Promise<IteratorResult<Uint8Array>>((_, reject) => { rejectRead = reject; }); },
    async return() { returned = true; return { done: true as const, value: undefined }; },
  }; } };
  const running = run(["-c", "."], source, {}, { signal: controller.signal });
  const rejection = assert.rejects(running, error => error === reason);
  await delay(5); controller.abort(reason); await rejection; rejectRead(new Error("late")); await delay(0); assert.equal(returned, true);
});

test("pending program/data filesystem reads receive cancellation signal", { timeout: 2000 }, async () => {
  for (const args of [["-f", "/filter"], [".", "/data"]]) {
    const controller = new AbortController(); const reason = new Error("abort fs"); const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, args[1]!, Buffer.from("1"));
    let seen = false, closed = false;
    let operationSignal: AbortSignal | undefined, releases = 0;
    const release = fs.release.bind(fs);
    fs.read = async (_ino, _fh, _offset, _size, options) => {
      operationSignal = options?.signal;
      assert.equal(operationSignal?.aborted, false); seen = true;
      await new Promise<void>(resolve => operationSignal!.addEventListener("abort", () => resolve(), { once: true }));
      operationSignal!.throwIfAborted(); return new Uint8Array();
    };
    fs.release = async (...args) => { closed = true; releases++; await release(...args); };
    const running = run(args, "", {}, { fs: fs, signal: controller.signal });
    const rejection = assert.rejects(running, error => error === reason);
    await delay(5); controller.abort(reason); await rejection;
    await delay(0); assert.ok(seen); assert.ok(closed);
    assert.equal(releases, 1);
    assert.equal(operationSignal?.aborted, true);
    assert.equal(operationSignal?.reason, reason);
  }
});

test("empty chunk producers still yield for timer-driven cancellation", { timeout: 2000 }, async () => {
  const controller = new AbortController(); const reason = new Error("abort empty chunks"); let closed = false;
  const source = (async function* () { try { while (true) yield new Uint8Array(); } finally { closed = true; } })();
  const timer = setTimeout(() => controller.abort(reason), 10);
  await assert.rejects(run(["-c", "."], source, {}, { signal: controller.signal }), error => error === reason);
  clearTimeout(timer); await delay(0); assert.equal(closed, true);
});

test("closed stdout propagates EPIPE and closes upstream immediately", async () => {
  const input = pendingSource("1\n"); const reason = new FsError("EPIPE", { syscall: "write" });
  await assert.rejects(run(["-c", "."], input.source, {}, { stdout: { async write() { throw reason; } } }), error => error === reason);
  assert.equal(input.reads(), 1); assert.equal(input.closed(), true);
});

test("abort interrupts stalled iterator return and ignores its late rejection", { timeout: 2000 }, async () => {
  const controller = new AbortController(); const reason = new Error("abort return");
  let rejectReturn!: (error: Error) => void; let returning!: () => void;
  const returnStarted = new Promise<void>(resolve => { returning = resolve; });
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { return { done: false as const, value: Buffer.from("1\n") }; },
    return() { returning(); return new Promise<IteratorResult<Uint8Array>>((_, reject) => { rejectReturn = reject; }); },
  }; } };
  const running = run(["-c", "."], source, {}, { signal: controller.signal, stdout: { async write() { throw new FsError("EPIPE"); } } });
  const rejection = assert.rejects(running, error => error === reason);
  await returnStarted; controller.abort(reason); await rejection; rejectReturn(new Error("late return")); await delay(0);
});

test("abort interrupts native reads and pending stdout with late rejection", { timeout: 2000 }, async () => {
  for (const mode of ["program", "data", "stdout"] as const) {
    const controller = new AbortController(); const reason = new Error(`abort ${mode}`);
    let rejectHost!: (error: Error) => void; let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const operation = (): Promise<Uint8Array> => { started(); return new Promise((_, reject) => { rejectHost = reject; }); };
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/program", Buffer.from(".")); await writeFuseFile(memory, "/data", Buffer.from("1"));
    const fs = memory;
    let operationSignal: AbortSignal | undefined, releases = 0;
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { releases++; await release(...args); };
    fs.read = async (_ino, _fh, _offset, _size, options) => {
      operationSignal = options?.signal;
      assert.equal(operationSignal?.aborted, false); return operation();
    };
    const args = mode === "program" ? ["-f", "/program"] : mode === "data" ? [".", "/data"] : ["-nc", "0"];
    const running = run(args, "", {}, { fs, signal: controller.signal, ...(mode === "stdout" ? { stdout: { async write() { await operation(); } } } : {}) });
    const rejection = assert.rejects(running, error => error === reason);
    await ready; controller.abort(reason);
    if (mode !== "stdout") {
      assert.equal(operationSignal?.aborted, true);
      assert.equal(operationSignal?.reason, reason);
      rejectHost(new Error("late host rejection"));
      await rejection;
      assert.equal(releases, 1);
    } else {
      await rejection;
      rejectHost(new Error("late host rejection"));
    }
    await delay(0);
  }
});

test("pre-aborted signals produce no command I/O", async () => {
  const controller = new AbortController(); const reason = new Error("already aborted"); controller.abort(reason);
  const source: ByteSource = { [Symbol.asyncIterator]() { throw new Error("must not acquire stdin"); } };
  await assert.rejects(run(["-c", "."], source, {}, { signal: controller.signal }), error => error === reason);
});

test("actual Shell pipeline transforms multiple values, slurps, and uses relative -f", { timeout: 3000 }, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await writeFuseFile(fs, "/work/filter.jq", Buffer.from(".a"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands()).use(structuredCommands());
  for (const program of ["jq -c '.a'", "jq -c -f filter.jq"]) {
    const result = await shell.exec(`printf '%s\\n' '{"a":1}' '{"a":2}' | ${program} | jq -sc 'add'`);
    assert.equal(result.stdout, "3\n"); assert.equal(result.exitCode, 0, result.stderr);
  }
});

test("actual Shell downstream head closes a large jq generator", { timeout: 3000 }, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), limits: { pipeHighWaterMark: 1 } }).use(standardCommands()).use(structuredCommands());
  const result = await shell.exec("jq -nc 'range(1000000000)' | head -n 1");
  assert.equal(result.stdout, "0\n"); assert.equal(result.exitCode, 0, result.stderr);
});

test("stream mode emits leaves before the document completes and honors backpressure", { timeout: 2000 }, async () => {
  const controller = new AbortController(); const reason = new Error("done");
  const input = pendingSource('[1,');
  let emitted!: () => void; const ready = new Promise<void>(resolve => { emitted = resolve; });
  const running = run(["--stream", "-c", "."], input.source, {}, {
    signal: controller.signal,
    stdout: { async write(chunk) {
      assert.equal(Buffer.from(chunk).toString(), '[[0],1]\n');
      emitted(); await new Promise<void>(() => {});
    } },
  });
  const rejection = assert.rejects(running, error => error === reason);
  await ready; assert.equal(input.reads(), 1); controller.abort(reason); await rejection;
  assert.equal(input.closed(), true);
});

test("actual Shell jq stream and sequence modes read virtual files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/nested", Buffer.from('{"a":[1]}'));
  await writeFuseFile(fs, "/sequence", Buffer.from('\x1e1\n\x1e2\n'));
  const shell = new Shell({ fs: fs }).use(structuredCommands());
  for (const mode of ["--stream", "--stream-errors"]) {
    const result = await shell.exec(`jq ${mode} -c . /nested`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '[["a",0],1]\n[["a",0]]\n[["a"]]\n');
  }
  const result = await shell.exec("jq --seq -c . /sequence");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '\x1e1\n\x1e2\n');
});
