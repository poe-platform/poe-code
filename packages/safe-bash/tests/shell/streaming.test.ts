import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { FsError, writeText } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";
import { Budget, Capture, Runtime } from "../../src/shell/runtime.js";
import { standardCommands } from "../../src/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const [source, stdout, exitCode] of [
  ["! false; echo rc:$?", "rc:0\n", 0],
  ["! true; echo rc:$?", "rc:1\n", 0],
  ["! ! false; echo rc:$?", "rc:1\n", 0],
  ["! ! true; echo rc:$?", "rc:0\n", 0],
  ["! ! ! false; echo rc:$?", "rc:0\n", 0],
  ["! ! ! true; echo rc:$?", "rc:1\n", 0],
  ["! ! ! ! false", "", 1],
  ["! ! true | false; echo rc:$?", "rc:1\n", 0],
  ["! ! ! true | false; echo rc:$?", "rc:0\n", 0],
  ["! ! false | true; echo rc:$?", "rc:0\n", 0],
  ["set -o pipefail; ! ! false | true; echo rc:$?", "rc:1\n", 0],
  ["set -o pipefail; ! ! ! false | true; echo rc:$?", "rc:0\n", 0],
  ["! ! status 7; echo rc:$?", "rc:7\n", 0],
  ["! ! ! status 7; echo rc:$?", "rc:0\n", 0],
  ["set -e; ! ! false; echo unreachable", "", 1],
  ["set -e; ! ! ! false; echo survived", "survived\n", 0],
  ["! ! false && echo unreachable || echo fallback", "fallback\n", 0],
  ["! ! ! false && echo success", "success\n", 0],
] as const) test(`pipeline negation: ${source}`, async () => {
  const { shell } = setup();
  shell.use(standardCommands());
  try {
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
  } finally { await shell.dispose(); }
});

for (const lastpipe of [false, true]) for (const pipefail of [false, true]) {
  for (const stage of ["builtin", "function"]) for (const form of ["plain", "negated", "conditional"]) {
    test(`pipeline uses entry pipefail=${pipefail}: lastpipe=${lastpipe}, ${stage}, ${form}`, async t => {
      const shell = new Shell({ fs: (createMemoryFuseFileSystem()), extensions: [arraysExtension()] });
      shell.use(standardCommands());
      t.after(() => shell.dispose());
      const toggle = `set ${pipefail ? "+o" : "-o"} pipefail`;
      const pipeline = `false | ${stage === "function" ? "toggle" : toggle}`;
      const report = 'printf "rc=%s stages=<%s>\\n" "$?" "${PIPESTATUS[*]}"';
      const command = form === "conditional"
        ? `if ${pipeline}; then ${report}; echo success; else ${report}; echo failure; fi`
        : `${form === "negated" ? "! " : ""}${pipeline}; ${report}`;
      const result = await shell.exec(`shopt -${lastpipe ? "s" : "u"} lastpipe
set ${pipefail ? "-o" : "+o"} pipefail
toggle() { ${toggle}; }
${command}
false | true
${report}`);
      const status = Number(form === "negated" ? !pipefail : pipefail);
      const branch = form === "conditional" ? `${pipefail ? "failure" : "success"}\n` : "";
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `rc=${status} stages=<1 0>\n${branch}rc=${Number(lastpipe ? !pipefail : pipefail)} stages=<1 0>\n`);
    });
  }
}

test("pipeline stage admission rejects before any stage starts", async context => {
  const { shell, commands } = setup();
  let effects = 0;
  let stages = 0;
  const original = Runtime.prototype.runCommandIsolated;
  context.mock.method(Runtime.prototype, "runCommandIsolated", function (this: Runtime, ...args: Parameters<Runtime["runCommandIsolated"]>) {
    stages++;
    return original.apply(this, args);
  });
  commands.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
  try {
    await assert.rejects(shell.exec(Array(65).fill("effect").join(" | "), { limits: { maxPipelineStages: 64 } }),
      error => error instanceof ShellLimitError && error.limit === "maxPipelineStages");
    assert.equal(stages, 0);
    assert.equal(effects, 0);
  } finally { await shell.dispose(); }
});

test("nested pipelines share admission with still-active outer stages", async () => {
  const { shell, commands } = setup({ limits: { maxPipelineStages: 3 } });
  let effects = 0;
  commands.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
  try {
    await assert.rejects(shell.exec("{ effect | effect; } | true"),
      error => error instanceof ShellLimitError && error.limit === "maxPipelineStages");
    assert.equal(effects, 0);
  } finally { await shell.dispose(); }
});

test("pipeline stage capacity admits the exact boundary and is reused sequentially", async () => {
  const { shell } = setup({ limits: { maxPipelineStages: 2, pipeHighWaterMark: 1 } });
  try {
    const sequential = await shell.exec("say x | pass; ".repeat(10));
    assert.equal(sequential.stdout, "x\n".repeat(10));
    const nested = await shell.exec("{ say nested | pass; } | pass", { limits: { maxPipelineStages: 4 } });
    assert.equal(nested.stdout, "nested\n");
    await assert.rejects(shell.exec("true | true | true"),
      error => error instanceof ShellLimitError && error.limit === "maxPipelineStages");
  } finally { await shell.dispose(); }
});

test("the default pipeline capacity admits all 64 stages concurrently", { timeout: 2000 }, async () => {
  const { shell, commands } = setup();
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  commands.register({ name: "together", async execute() {
    if (++started === 64) release();
    await gate;
    return { exitCode: 0 };
  } });
  try {
    assert.equal((await shell.exec(Array(64).fill("together").join(" | "))).exitCode, 0);
    assert.equal(started, 64);
  } finally { release(); await shell.dispose(); }
});

for (const maxPipelineStages of [5, 6]) test(`parallel nested pipelines require six aggregate stage slots: ${maxPipelineStages}`, { timeout: 2000 }, async () => {
  const { shell, commands } = setup({ limits: { maxPipelineStages } });
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  commands.register({ name: "together", async execute({ signal }) {
    if (++started === 4) release();
    await Promise.race([gate, new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))]);
    signal.throwIfAborted();
    return { exitCode: 0 };
  } });
  try {
    const execution = shell.exec("{ together | together; } | { together | together; }");
    if (maxPipelineStages === 6) {
      assert.equal((await execution).exitCode, 0);
      assert.equal(started, 4);
    } else {
      await assert.rejects(execution, error => error instanceof ShellLimitError && error.limit === "maxPipelineStages");
      assert.ok(started < 4);
    }
  } finally { release(); await shell.dispose(); }
});

for (const maxPipelineStages of [0, 1]) test(`pipeline capacity ${maxPipelineStages} permits commands without pipeline setup`, async () => {
  const { shell } = setup({ limits: { maxPipelineStages } });
  try {
    assert.equal((await shell.exec("true; ! false; eval 'true'; (true)")).exitCode, 0);
    await assert.rejects(shell.exec("true | true"),
      error => error instanceof ShellLimitError && error.limit === "maxPipelineStages");
    assert.equal((await shell.exec("true | true", { limits: { maxPipelineStages: 2 } })).exitCode, 0);
  } finally { await shell.dispose(); }
});

test("pipeline limits use constructor and per-execution integer validation", async () => {
  const { shell } = setup({ limits: { maxPipelineStages: Infinity } });
  try { assert.equal((await shell.exec("true | true", { limits: { maxPipelineStages: Infinity } })).exitCode, 0); }
  finally { await shell.dispose(); }
  for (const maxPipelineStages of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => setup({ limits: { maxPipelineStages } }), RangeError);
    const { shell } = setup();
    try { await assert.rejects(shell.exec("true", { limits: { maxPipelineStages } }), RangeError); }
    finally { await shell.dispose(); }
  }
});

test("pipeline reservation survives cancellation until underlying stage work settles", { timeout: 2000 }, async context => {
  const { shell } = setup({ limits: { maxPipelineStages: 2 } });
  let released = 0;
  const reserve = Budget.prototype.reservePipelineStages;
  context.mock.method(Budget.prototype, "reservePipelineStages", function (this: Budget, count: number) {
    const release = reserve.call(this, count);
    return () => { released++; release(); };
  });
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const underlying: Promise<number>[] = [];
  let completed = 0;
  const original = Runtime.prototype.runCommandIsolated;
  context.mock.method(Runtime.prototype, "runCommandIsolated", function (this: Runtime, ...args: Parameters<Runtime["runCommandIsolated"]>) {
    const work = original.apply(this, args).finally(async () => {
      if (++completed === 2) ready();
      await gate;
    });
    underlying.push(work);
    return work;
  });
  const controller = new AbortController();
  const execution = shell.exec("true | true", { signal: controller.signal });
  try {
    await started;
    controller.abort(0);
    await assert.rejects(execution, error => Object.is(error, 0));
    assert.equal(released, 0);
    finish();
    await Promise.all(underlying);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(released, 1);
  } finally { finish(); await shell.dispose(); }
});

test("pipeline setup failure preserves a falsey reason and releases admission", async context => {
  const { shell } = setup({ limits: { maxPipelineStages: 2 } });
  let released = 0;
  const reserve = Budget.prototype.reservePipelineStages;
  context.mock.method(Budget.prototype, "reservePipelineStages", function (this: Budget, count: number) {
    const release = reserve.call(this, count);
    return () => { released++; release(); };
  });
  const original = Runtime.prototype.runCommandIsolated;
  let failed = false;
  context.mock.method(Runtime.prototype, "runCommandIsolated", function (this: Runtime, ...args: Parameters<Runtime["runCommandIsolated"]>) {
    if (!failed) { failed = true; throw false; }
    return original.apply(this, args);
  });
  try {
    await assert.rejects(shell.exec("true | true"), error => Object.is(error, false));
    assert.equal(released, 1);
    assert.equal((await shell.exec("true | true")).exitCode, 0);
    assert.equal(released, 2);
  } finally { await shell.dispose(); }
});

test("partial pipe creation releases admission and closes already-created pipes", async context => {
  const { shell } = setup({ limits: { maxPipelineStages: 3 } });
  let released = 0;
  let stages = 0;
  let borrowedAbortedAtRelease: boolean | undefined;
  const phase: { value: "idle" | "building" | "cleanup" } = { value: "idle" };
  const events: string[] = [];
  let borrowedSignal: AbortSignal;
  let subscriptionsBefore: unknown[] = [];
  let subscriptionsAtRefusal: unknown[] = [];
  let subscriptionsAtConsumerClose: unknown[] = [];
  let subscriptionsAtRelease: unknown[] = [];
  const subscriptions = (signal: AbortSignal): unknown[] => {
    const record = signal as unknown as Record<symbol, unknown>;
    if (!record[Symbol.for("safe-bash.managedSignal")]) return getEventListeners(signal, "abort");
    const waiters = record[Symbol.for("safe-bash.managedWaiters")];
    return waiters instanceof Set ? [...waiters] : waiters === undefined ? [] : [waiters];
  };
  const retired: AbortSignal[] = [];
  const abort = AbortController.prototype.abort;
  const pipeline = Runtime.prototype.pipeline;
  const run = Runtime.prototype.runCommandIsolated;
  context.mock.method(Runtime.prototype, "pipeline", function (this: Runtime, ...args: Parameters<Runtime["pipeline"]>) {
    borrowedSignal = this.signal;
    subscriptionsBefore = subscriptions(borrowedSignal);
    return pipeline.apply(this, args);
  });
  context.mock.method(AbortController.prototype, "abort", function (this: AbortController, ...args: Parameters<AbortController["abort"]>) {
    const result = abort.apply(this, args);
    if (phase.value === "cleanup") {
      subscriptionsAtConsumerClose = subscriptions(borrowedSignal);
      retired.push(this.signal);
      events.push("consumer-closed");
    }
    return result;
  });
  context.mock.method(Runtime.prototype, "runCommandIsolated", function (this: Runtime, ...args: Parameters<Runtime["runCommandIsolated"]>) {
    stages++;
    return run.apply(this, args);
  });
  const reserve = Budget.prototype.reservePipelineStages;
  context.mock.method(Budget.prototype, "reservePipelineStages", function (this: Budget, count: number) {
    const release = reserve.call(this, count);
    let reads = 0;
    Object.defineProperty(this.limits, "pipeHighWaterMark", { configurable: true, get() {
      if (++reads === 2) {
        subscriptionsAtRefusal = subscriptions(borrowedSignal);
        phase.value = "cleanup";
        events.push("construction-refused");
        throw null;
      }
      phase.value = "building";
      return 1;
    } });
    return () => {
      borrowedAbortedAtRelease = borrowedSignal.aborted;
      subscriptionsAtRelease = subscriptions(borrowedSignal);
      events.push("admission-released");
      released++;
      phase.value = "idle";
      release();
    };
  });
  try {
    await assert.rejects(shell.exec("true | true | true"), error => Object.is(error, null));
    assert.equal(released, 1);
    assert.equal(stages, 0);
    const added = subscriptionsAtRefusal.filter(subscription => !subscriptionsBefore.includes(subscription));
    assert.equal(added.length, 1);
    assert.ok(subscriptionsAtConsumerClose.includes(added[0]));
    assert.deepEqual(subscriptionsAtRelease, subscriptionsBefore);
    assert.equal(borrowedAbortedAtRelease, false);
    assert.equal(retired.length, 1);
    assert.notEqual(retired[0], borrowedSignal!);
    assert.equal(retired[0]!.aborted, true);
    assert.ok(retired[0]!.reason instanceof FsError);
    assert.equal(retired[0]!.reason.code, "EPIPE");
    assert.deepEqual(events, ["construction-refused", "consumer-closed", "admission-released"]);
  } finally {
    context.mock.restoreAll();
    await shell.dispose();
  }
  assert.equal(AbortController.prototype.abort, abort);
  assert.equal(Runtime.prototype.pipeline, pipeline);
  assert.equal(Runtime.prototype.runCommandIsolated, run);
  assert.equal(Budget.prototype.reservePipelineStages, reserve);
});

test("pipes preserve bytes and launch downstream before upstream completes", { timeout: 3000 }, async () => {
  const { shell, commands } = setup({ limits: { pipeHighWaterMark: 1 } });
  let release!: () => void;
  const consumed = new Promise<void>((resolve) => { release = resolve; });
  commands.register({ name: "producer", async execute({ stdout }) {
    await stdout.write(Uint8Array.from([0, 255, 195]));
    await consumed;
    await stdout.write(Uint8Array.from([169, 128]));
    return { exitCode: 0 };
  } });
  commands.register({ name: "consumer", async execute({ stdin, stdout }) {
    for await (const chunk of stdin) { release(); await stdout.write(chunk); }
    return { exitCode: 0 };
  } });
  const result = await shell.exec("producer | consumer | pass");
  assert.equal(result.exitCode, 0);
  assert.deepEqual([...result.stdoutBytes], [0, 255, 195, 169, 128]);
});

test("early downstream exit and unused pipeline input do not deadlock", { timeout: 3000 }, async () => {
  const { shell, commands } = setup({ limits: { pipeHighWaterMark: 1 } });
  let writes = 0;
  commands.register({ name: "forever", async execute({ stdout }) {
    while (true) { await writeText(stdout, "chunk"); writes++; }
  } });
  commands.register({ name: "first", async execute({ stdin, stdout }) {
    for await (const chunk of stdin) { await stdout.write(chunk); break; }
    return { exitCode: 0 };
  } });
  assert.equal((await shell.exec("forever | first")).stdout, "chunk");
  assert.equal((await shell.exec("forever | true")).exitCode, 0);
  assert.equal((await shell.exec("forever | missing-command")).exitCode, 127);
  assert.ok(writes < 10);
});

test("pipeline redirects replace endpoints without leaving blocked writers", { timeout: 3000 }, async () => {
  const { shell } = setup({ limits: { pipeHighWaterMark: 1 } });
  assert.equal((await shell.exec("say file > input; bytes | pass < input")).stdout, "file\n");
  assert.equal((await shell.exec("bytes > output | pass")).stdout, "");
});

test("streaming external sinks receive exact bytes and results retain captures", async () => {
  const { shell } = setup();
  const chunks: number[] = [];
  const result = await shell.exec("bytes | pass", { stdout: { async write(chunk) { chunks.push(...chunk); } } });
  assert.deepEqual(chunks, [0, 255, 195, 169, 128, 10]);
  assert.deepEqual([...result.stdoutBytes], chunks);
  assert.deepEqual([...(await shell.exec("pass", { stdin: Uint8Array.from([255, 0]) })).stdoutBytes], [255, 0]);
});

for (const length of [0, 17, 4096, 8192]) {
  test(`terminal result extraction copies only necessary bytes and releases captures before decoding: ${length}`, async context => {
    const { shell, commands } = setup({ limits: { maxOutputBytes: Math.max(1, length * 2) } });
    const captures = new Set<Capture>();
    const decodings: { input: unknown; retainedChunks: number; retainedBytes: number }[] = [];
    const originalWrite = Capture.prototype.write;
    context.mock.method(Capture.prototype, "write", function (this: Capture, chunk: Uint8Array) {
      captures.add(this);
      return originalWrite.call(this, chunk);
    });
    const originalDecode = TextDecoder.prototype.decode;
    context.mock.method(TextDecoder.prototype, "decode", function (this: typeof TextDecoder.prototype, ...args: Parameters<typeof originalDecode>) {
      decodings.push({
        input: args[0],
        retainedChunks: [...captures].reduce((total, capture) => total + capture.chunks.length, 0),
        retainedBytes: [...captures].reduce((total, capture) => total + capture.length, 0),
      });
      return originalDecode.apply(this, args);
    });
    const set = context.mock.method(Uint8Array.prototype, "set");
    let cleaned = false;
    commands.register({ name: "emit-owned", async execute(command) {
      command.registerCleanup!(async () => { await Promise.resolve(); cleaned = true; });
      for (const channel of ["stdout", "stderr"] as const) {
        if (!length) await command[channel].write(new Uint8Array());
        for (let offset = 0; offset < length; offset += 4096) {
          const producer = new Uint8Array(Math.min(4096, length - offset)).fill(channel === "stdout" ? 65 : 66);
          await command[channel].write(producer);
          producer.fill(90);
        }
      }
      return { exitCode: 7 };
    } });
    let delivered = 0;
    const sink = { async write(chunk: Uint8Array) { delivered += chunk.byteLength; chunk.fill(89); } };
    try {
      const result = await shell.exec("emit-owned", { stdout: sink, stderr: sink });
      assert.equal(result.exitCode, 7);
      assert.equal(cleaned, true);
      assert.equal(delivered, length * 2);
      assert.equal(captures.size, 2);
      for (const capture of captures) {
        assert.equal(capture.chunks.length, 0);
        assert.equal(capture.length, 0);
      }
      if (length === 0) assert.equal(decodings.filter(call => call.input === result.stdoutBytes || call.input === result.stderrBytes).length, 0, "empty results skip decoding");
      for (const [bytes, expected] of [[result.stdoutBytes, 65], [result.stderrBytes, 66]] as const) {
        const copiedBytes = set.mock.calls.reduce((total, call) => total + (call.this === bytes ? call.arguments[0].length : 0), 0);
        assert.equal(copiedBytes, length <= 4096 ? 0 : length, "terminal assembly copy bytes");
        assert.equal(bytes.byteLength, length);
        assert.equal(bytes.buffer.byteLength, length);
        assert.ok(bytes.every(byte => byte === expected));
        if (length > 0) {
          const decoding = decodings.find(call => call.input === bytes);
          assert.ok(decoding);
          assert.deepEqual({ chunks: decoding.retainedChunks, bytes: decoding.retainedBytes }, { chunks: 0, bytes: 0 });
        }
        bytes.fill(88);
      }
      assert.equal(result.stdout, "A".repeat(length));
      assert.equal(result.stderr, "B".repeat(length));
    } finally { await shell.dispose(); }
  });
}

test("AbortSignal reaches commands and releases blocked pipelines", { timeout: 3000 }, async () => {
  const { shell, commands } = setup();
  let ready!: () => void;
  const started = new Promise<void>((resolve) => { ready = resolve; });
  let observed: AbortSignal | undefined;
  commands.register({ name: "host-wait", async execute({ signal }) {
    observed = signal;
    ready();
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    signal.throwIfAborted();
    return { exitCode: 0 };
  } });
  const controller = new AbortController();
  const task = shell.exec("bytes | host-wait", { signal: controller.signal });
  await started;
  const reason = new Error("cancelled by test");
  controller.abort(reason);
  await assert.rejects(task, (error) => error === reason);
  assert.equal(observed?.aborted, true);
  await assert.rejects(shell.exec("say never", { signal: controller.signal }), (error) => error === reason);
});

test("output, command, loop, source and expansion budgets reject deterministically", { timeout: 3000 }, async () => {
  const { shell } = setup();
  for (const [script, limits, expected] of [
    ["bytes | pass", { maxOutputBytes: 3 }, "maxOutputBytes"],
    ["true; true", { maxCommands: 1 }, "maxCommands"],
    ["while true; do true; done", { maxLoopIterations: 2 }, "maxLoopIterations"],
    ["say too long", { maxSourceBytes: 2 }, "maxSourceBytes"],
    ["args a b c", { maxExpansionFields: 2 }, "maxExpansionFields"],
    ['VALUE=abc; VALUE=$VALUE$VALUE$VALUE; args "$VALUE"', { maxExpansionBytes: 8 }, "maxExpansionBytes"],
    ['say "$(say "$(say nested)")"', { maxSubstitutionDepth: 1 }, "maxSubstitutionDepth"],
    ["recur() { recur; }; recur", { maxSubstitutionDepth: 2 }, "maxSubstitutionDepth"],
  ] as const) {
    await assert.rejects(shell.exec(script, { limits }), (error) => error instanceof ShellLimitError && error.limit === expected, script);
  }
});

test("middleware, asynchronous plugins and filesystem factories compose", async () => {
  const { shell, fs } = setup();
  const events: string[] = [];
  shell.use(async (context, next) => { events.push(`before:${context.command}`); const result = await next(); events.push(`after:${result.exitCode}`); return result; });
  shell.use({ name: "test", async setup(host) {
    await Promise.resolve();
    host.commands.register({ name: "plugin-command", async execute({ stdout }) { await writeText(stdout, "plugin"); return { exitCode: 4 }; } });
    host.registerFileSystem("test", () => fs);
  }, dispose() { events.push("dispose"); } });
  assert.equal((await shell.exec("plugin-command")).stdout, "plugin");
  assert.deepEqual(events, ["before:plugin-command", "after:4"]);
  assert.equal(await shell.createFileSystem("test"), fs);
  await shell.dispose();
  assert.equal(events.at(-1), "dispose");
  await assert.rejects(shell.exec("true"), /disposed/u);
});

test("parallel exec calls cannot leak environment, cwd or status", async () => {
  const { shell, fs } = setup();
  await mkdirFusePath(fs, "/other");
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => shell.exec('cd /other; VALUE=local; say "$VALUE"; pwd; status 7', { env: { VALUE: String(index) } })));
  assert.ok(results.every((result) => result.stdout === "local\n/other\n" && result.exitCode === 7));
  assert.equal((await shell.exec('args "$VALUE" "$?"; pwd')).stdout, '["","0"]/\n');
});

for (const source of ["generate", "generate | pass", "sh -c generate", "generate & wait"]) test(`noncapturing execution streams reused chunks: ${source}`, async context => {
  const { shell, commands, fs } = setup({ backgroundJobs: true, limits: { pipeHighWaterMark: 4096 } });
  let produced = 0;
  let consumed = 0;
  let outstanding = 0;
  const chunk = new Uint8Array(4096);
  commands.register({ name: "generate", async execute({ stdout, stderr }) {
    for (let index = 0; index < 128; index++) {
      chunk.fill(index);
      produced += chunk.length;
      outstanding = Math.max(outstanding, produced - consumed);
      await stdout.write(chunk);
    }
    await stderr.write(Uint8Array.of(255, 0));
    return { exitCode: 0 };
  } });
  for (const method of ["writeRawSync", "takeBytes"] as const) context.mock.method(Capture.prototype, method, () => { throw new Error(`unexpected capture ${method}`); });
  for (const method of ["read", "write", "append", "open"] as const) Object.defineProperty(fs, method, {value() { throw new Error(`unexpected storage ${method}`); }});
  let errors = 0;
  try {
    const result = await shell.exec(source, {
      captureOutput: false,
      stdout: { async write(bytes) {
        const expected = consumed / chunk.length;
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(bytes.length, chunk.length);
        assert.ok(bytes.every(byte => byte === expected));
        consumed += bytes.length;
      } },
      stderr: { async write(bytes) { assert.deepEqual(bytes, Uint8Array.of(255, 0)); errors++; } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.length + result.stderrBytes.length, 0);
    assert.equal(consumed, 128 * chunk.length);
    assert.equal(errors, 1);
    assert.ok(outstanding <= 3 * chunk.length, `outstanding bytes: ${outstanding}`);
  } finally { await shell.dispose(); }
});

for (const captureOutput of [false, true]) test(`capture mode preserves binary sinks and hook metadata: ${captureOutput}`, async () => {
  const { shell } = setup();
  const chunks: number[] = [];
  try {
    const result = await shell.exec("bytes; status 7", {
      captureOutput,
      stdout: { async write(bytes) { chunks.push(...bytes); } },
      onState(_state, hookResult) {
        assert.equal(hookResult.exitCode, 7);
        assert.equal(hookResult.stdoutBytes.length, captureOutput ? 6 : 0);
      },
    });
    assert.deepEqual(chunks, [0, 255, 195, 169, 128, 10]);
    assert.equal(result.exitCode, 7);
    assert.equal(result.stdoutBytes.length, captureOutput ? 6 : 0);
  } finally { await shell.dispose(); }
});

test("noncapturing mode bypasses warm captures and discards omitted sinks with output accounting", async () => {
  const { fs } = setup();
  const shell = new Shell({ fs: fs });
  try {
    await shell.exec("");
    const result = await shell.exec("pwd; pwd >&2", { captureOutput: false });
    assert.equal(result.stdoutBytes.length + result.stderrBytes.length, 0);
    await assert.rejects(shell.exec("pwd", { captureOutput: false, limits: { maxOutputBytes: 1 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.equal((await shell.exec("pwd")).stdout, "/\n");
  } finally { await shell.dispose(); }
});

test("noncapturing command substitution retains only semantic output and respects explicit quotas", async context => {
  const { shell } = setup();
  let captured = 0;
  const original = Capture.prototype.writeRawSync;
  context.mock.method(Capture.prototype, "writeRawSync", function (this: Capture, bytes: Uint8Array) {
    captured += bytes.length;
    return original.call(this, bytes);
  });
  let output = "";
  try {
    const result = await shell.exec('value=$(say retained); say "$value"', {
      captureOutput: false, stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.stdout, "");
    assert.equal(output, "retained\n");
    assert.equal(captured, "retained\n".length);
    await assert.rejects(shell.exec('value=$(say retained)', { captureOutput: false, limits: { maxOutputBytes: 3 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  } finally { await shell.dispose(); }
});

test("noncapturing session background output survives the foreground return without capture", async context => {
  const { shell, commands } = setup({ backgroundJobs: true });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  commands.register({ name: "later", async execute({ stdout }) {
    await gate;
    await stdout.write(Uint8Array.of(42));
    return { exitCode: 0 };
  } });
  context.mock.method(Capture.prototype, "writeRawSync", () => { throw new Error("background capture"); });
  context.mock.method(Capture.prototype, "takeBytes", () => { throw new Error("background concatenation"); });
  const session = shell.createSession();
  let count = 0;
  try {
    const result = await session.exec("later &", { captureOutput: false, stdout: { async write(bytes) { count += bytes.length; } } });
    assert.equal(count, 0);
    assert.equal(result.stdoutBytes.length, 0);
    release();
    assert.equal((await session.exec("wait", { captureOutput: false })).exitCode, 0);
    assert.equal(count, 1);
  } finally { release(); await session.dispose(); await shell.dispose(); }
});

for (const captureOutput of [false, true]) for (const cancel of [false, true]) test(`sink failure settles cleanup: capture=${captureOutput}, cancellation=${cancel}`, async () => {
  const { shell, commands } = setup();
  const controller = new AbortController();
  const reason = new Error("sink stopped");
  let cleaned = false;
  commands.register({ name: "produce", async execute({ stdout, registerCleanup }) {
    registerCleanup!(async () => { await Promise.resolve(); cleaned = true; });
    await stdout.write(Uint8Array.of(1));
    return { exitCode: 0 };
  } });
  try {
    const execution = shell.exec("produce", {
      captureOutput, signal: controller.signal,
      stdout: { async write() {
        if (cancel) controller.abort(reason);
        throw reason;
      } },
      stderr: { async write() { throw reason; } },
    });
    if (cancel) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 1);
    assert.equal(cleaned, true);
  } finally { await shell.dispose(); }
});

test("noncapturing execution preserves owned output enrollment", async () => {
  const { shell, commands } = setup();
  let writes = 0;
  const consumerClosed = new AbortController().signal;
  commands.register({ name: "owned", async execute({ stdout }) {
    assert.ok(stdout.ownedOutput);
    assert.equal(stdout.ownedOutput.consumerClosed, consumerClosed);
    await stdout.ownedOutput.write(Uint8Array.of(255));
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("owned", { captureOutput: false, stdout: {
      async write() { throw new Error("ordinary sink path"); },
      ownedOutput: { consumerClosed, async write(bytes) { assert.deepEqual(bytes, Uint8Array.of(255)); writes++; } },
    } });
    assert.equal(result.exitCode, 0);
    assert.equal(writes, 1);
  } finally { await shell.dispose(); }
});
