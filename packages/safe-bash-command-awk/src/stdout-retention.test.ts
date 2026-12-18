import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";

function runtime(program: string, limits: TextProgramOptions) {
  const controller = new AbortController();
  const retention = new AwkRetention(limits.maxRetainedBytes ?? Infinity, controller.signal);
  const chunks: string[] = [];
  const context: CommandContext = {
    command: "awk", args: [], argumentValues: createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(chunk) { chunks.push(new TextDecoder().decode(chunk)); } },
    stderr: { async write() {} },
  };
  const budget = new Budget(context, limits);
  budget.checkpointSync = () => undefined;
  const instance = new AwkRuntime(new AwkParser(program, builtinArities).parse(), context, budget, retention, [], []);
  return { instance, context, controller, retention, chunks };
}

const records = ["x", "y", "z"].map(character => character.repeat(39) + "\n");
const programs = [
  ["sync print", `END { ${records.map(record => `print "${record.trim()}"`).join("; ")} }`],
  ["async print", `BEGIN { ${records.map(record => `print "${record.trim()}"`).join("; ")} }`],
  ["printf", `END { ${records.map(record => `printf "%s\\n", "${record.trim()}"`).join("; ")} }`],
  ["stdout redirection", `END { ${records.map(record => `print "${record.trim()}" > "/dev/stdout"`).join("; ")} }`],
  ["async print argument", `function value(x) { ${records.map((record, index) => `if (x == ${index}) return "${record.trim()}"`).join("; ")} } END { print value(0); print value(1); print value(2) }`],
] as const;

for (const [name, program] of programs) {
  test(`${name} rejects a record before exceeding the 64-byte retention capacity`, async () => {
    const host = runtime(program, { maxBufferBytes: 64, maxRetainedBytes: 64 });
    await assert.rejects(async () => await host.instance.runSyncOrAsync(), /retained text limit exceeded/);
    assert.deepEqual(host.chunks, []);
    assert.equal(host.retention.retainedBytes, 0);
  });

  for (const limits of [
    { maxBufferBytes: 64, maxRetainedBytes: 256 },
    { maxBufferBytes: 256, maxRetainedBytes: 90 },
  ]) test(`${name} flushes before exceeding ${JSON.stringify(limits)}`, async () => {
    const host = runtime(program, limits);
    const baseline = host.retention.retainedBytes + (name === "async print" ? 0 : 1); // END retains FILENAME="-".
    host.context.stdout.write = async chunk => {
      assert.equal(chunk.length, 40);
      assert.equal(host.retention.retainedBytes, baseline + chunk.length);
      assert.ok(host.retention.retainedBytes <= limits.maxRetainedBytes);
      host.chunks.push(new TextDecoder().decode(chunk));
    };
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.deepEqual(host.chunks, records);
    assert.equal(host.retention.retainedBytes, 0);
  });
}

test("bare print accounts for the current record and stdout independently", async () => {
  const host = runtime('BEGIN { $0="record"; print; fflush() }', { maxBufferBytes: 64, maxRetainedBytes: 64 });
  const baseline = host.retention.retainedBytes;
  host.context.stdout.write = async chunk => {
    assert.equal(new TextDecoder().decode(chunk), "record\n");
    assert.equal(host.retention.retainedBytes, baseline + 12 + chunk.length);
  };
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(host.retention.retainedBytes, 0);
});

for (const mode of ["success", "rejection", "cancellation"] as const) {
  test(`stdout backpressure retains bytes and prevents input reads until ${mode}`, async () => {
    const host = runtime(`BEGIN { print "${records[0]!.trim()}"; print "${records[1]!.trim()}" } { print }`,
      { maxBufferBytes: 64, maxRetainedBytes: 128 });
    const baseline = host.retention.retainedBytes;
    let start!: () => void, resume!: () => void, reject!: (reason: Error) => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const pending = new Promise<void>((resolve, fail) => { resume = resolve; reject = fail; });
    const failure = new Error("stdout stopped");
    let reads = 0;
    Object.assign(host.context, { stdin: { [Symbol.asyncIterator]() { return { async next() { reads++; return { done: true, value: undefined }; } }; } } });
    host.context.stdout.write = async chunk => {
      assert.equal(chunk.length, 40);
      assert.equal(host.retention.retainedBytes, baseline + chunk.length + host.chunks.length);
      host.chunks.push(new TextDecoder().decode(chunk));
      start();
      await pending;
    };
    const execution = Promise.resolve(host.instance.runSyncOrAsync());
    const settled = mode === "success" ? execution.then(code => assert.equal(code, 0))
      : assert.rejects(execution, error => error === failure);
    await started;
    assert.equal(reads, 0);
    assert.deepEqual(host.chunks, [records[0]]);
    assert.equal(host.retention.retainedBytes, baseline + 40);
    if (mode === "cancellation") host.controller.abort(failure);
    else if (mode === "rejection") reject(failure);
    else resume();
    await settled;
    resume();
    assert.equal(reads, mode === "success" ? 1 : 0);
    assert.deepEqual(host.chunks, mode === "success" ? records.slice(0, 2) : [records[0]]);
    assert.equal(host.retention.retainedBytes, 0);
  });
}

for (const throws of [false, true]) test(`synchronous stdout releases its reservation (throws=${throws})`, async () => {
  const host = runtime(programs[0][1], { maxBufferBytes: 64, maxRetainedBytes: 128 });
  const baseline = host.retention.retainedBytes + 1; // END retains FILENAME="-".
  const failure = new Error("sync sink stopped");
  Object.assign(host.context.stdout, { writeSync(chunk: Uint8Array) {
    assert.equal(chunk.length, 40);
    assert.equal(host.retention.retainedBytes, baseline + chunk.length);
    if (throws) throw failure;
    host.chunks.push(new TextDecoder().decode(chunk));
    return true;
  } });
  if (throws) await assert.rejects(async () => await host.instance.runSyncOrAsync(), error => error === failure);
  else {
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.deepEqual(host.chunks, records);
  }
  assert.equal(host.retention.retainedBytes, 0);
});

test("omitted quotas preserve the existing 16 KiB batch threshold", async () => {
  const host = runtime('BEGIN { for (i=0; i<16385; i++) printf "x" }', {});
  host.context.stdout.write = async chunk => {
    assert.equal(host.retention.retainedBytes, 30 + chunk.length);
    host.chunks.push(new TextDecoder().decode(chunk));
  };
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.deepEqual(host.chunks.map(chunk => chunk.length), [16384, 1]);
  assert.equal(host.chunks.join(""), "x".repeat(16385));
  assert.equal(host.retention.retainedBytes, 0);
});

for (const cancel of [false, true]) test(`buffered stdout is released after execution stops (cancel=${cancel})`, async () => {
  const host = runtime('BEGIN { print "queued"; while (1) {} }', { maxBufferBytes: 64, maxRetainedBytes: 64, maxSteps: 100 });
  if (cancel) {
    const checkpoint = host.instance.budget.checkpointSync.bind(host.instance.budget);
    host.instance.budget.checkpointSync = () => {
      if (host.retention.retainedBytes > 30) host.controller.abort(new Error("cancel buffered stdout"));
      host.controller.signal.throwIfAborted();
      return checkpoint();
    };
  }
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), cancel ? /cancel buffered stdout/ : /step limit exceeded/);
  assert.deepEqual(host.chunks, cancel ? [] : ["queued\n"]);
  assert.equal(host.retention.retainedBytes, 0);
});
