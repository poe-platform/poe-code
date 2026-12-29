import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { createPrintfCommand, formatPrintf } from "./index.js";

function fixture(args: readonly string[], overrides: Partial<CommandContext> = {}) {
  const chunks: Uint8Array[] = [], diagnostics: string[] = [];
  const context: CommandContext = {
    command: "printf", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { diagnostics.push(Buffer.from(bytes).toString()); } },
    ...overrides,
  };
  return { context, chunks, diagnostics, text: () => Buffer.concat(chunks).toString() };
}

for (const format of ["[%s]", "%s\\n", "%08d\\n"]) {
  test(`coalesces 1000 repeated ${format} operands into one write`, async () => {
    const args = Array.from({ length: 1000 }, (_, i) => String(i));
    const run = fixture([format, ...args]);
    assert.equal((await createPrintfCommand().execute(run.context)).exitCode, 0);
    const expected = args.map(value => format === "[%s]" ? `[${value}]`
      : `${format === "%08d\\n" ? value.padStart(8, "0") : value}\n`).join("");
    assert.equal(run.text(), expected);
    assert.equal(run.chunks.length, 1);
  });
}

test("large formatting output streams bounded chunks and accounts staging memory", async () => {
  let retained = 0, peak = 0;
  const run = fixture(["[%s]", ...Array<string>(10).fill("x".repeat(10000))], {
    memoryBudget: { reserve(bytes) { retained += bytes; peak = Math.max(peak, retained); return () => { retained -= bytes; }; } },
  });
  await formatPrintf(run.context);
  assert.equal(run.text(), `[${"x".repeat(10000)}]`.repeat(10));
  assert.ok(run.chunks.length > 1 && run.chunks.length <= 8);
  assert.ok(run.chunks.every(chunk => chunk.length <= 16384));
  assert.ok(peak > 0 && peak <= 32768);
  assert.equal(retained, 0);
});

for (const [limit, expected] of [[0, ""], [1, "["], [2, "[a"], [3, "[a]"], [4, "[a]["], [5, "[a]["], [6, "[a][bc"], [100, "[a][bc]"]] as const) {
  test(`parent quota ${limit} preserves whole fragment admission`, async () => {
    const registerCleanup = () => {};
    const reason = new Error("parent output quota");
    let written = "";
    const budget = { sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => limit - written.length };
    filesystemOutputBudgets.set(registerCleanup, budget);
    const run = fixture(["[%s]", "a", "bc"], { registerCleanup, stdout: { async write(bytes) {
      if (bytes.length > budget.remainingBytes()) throw reason;
      written += Buffer.from(bytes).toString();
    } } });
    if (limit < 7) await assert.rejects(formatPrintf(run.context), error => error === reason);
    else await formatPrintf(run.context);
    assert.equal(written, expected);
  });
}

test("five-byte parent quota retains the reported prefix", async () => {
  const registerCleanup = () => {};
  let written = "";
  const reason = new Error("parent output quota");
  const budget = { sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => 5 - written.length };
  filesystemOutputBudgets.set(registerCleanup, budget);
  const run = fixture(["[%s]", "a", "b", "c"], { registerCleanup, stdout: { async write(bytes) {
    if (bytes.length > budget.remainingBytes()) throw reason;
    written += Buffer.from(bytes).toString();
  } } });
  await assert.rejects(formatPrintf(run.context), error => error === reason);
  assert.equal(written, "[a][b");
});

test("hosts without remaining quota information retain fragment writes", async () => {
  const registerCleanup = () => {};
  filesystemOutputBudgets.set(registerCleanup, { sinkBudget: sink => sink });
  const run = fixture(["[%s]", "a", "b"], { registerCleanup });
  await formatPrintf(run.context);
  assert.equal(run.text(), "[a][b]");
  assert.equal(run.chunks.filter(chunk => chunk.length).length, 6);
});

for (const format of ["prefix%Z", "prefix%1000001s", "prefix%.*s"]) {
  test(`publishes the prefix before format failure: ${format}`, async () => {
    const run = fixture([format, "1001", "x"]);
    const result = await createPrintfCommand({ limits: { maxWidth: 1_000_000, maxPrecision: 1000 } }).execute(run.context);
    assert.equal(result.exitCode, 1);
    assert.equal(run.text(), "prefix");
    assert.equal(run.diagnostics.length, 1);
  });
}

test("diagnostics and count assignments observe prior output in order", async () => {
  const events: string[] = [];
  const run = fixture(["%s%n:%d;", "é", "a", "bad", "abcdef", "b", "2"], {
    stdout: { async write(bytes) { events.push(`out:${Buffer.from(bytes).toString()}`); } },
    stderr: { async write() { events.push("diagnostic"); } },
  });
  const result = await formatPrintf(run.context, undefined, async (name, count) => { events.push(`${name}:${count}`); });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(events, ["out:é", "a:2", "out::", "diagnostic", "out:0;abcdef", "b:6", "out::2;"]);
});

test("raw bytes, dynamic width and precision, and early stop survive batching", async () => {
  const values = createCommandArguments(["[%*.*s]%bTAIL", "-5", "2", shellValueFromBytes(Uint8Array.of(255, 0, 128)), "é\\0\\cignored"]);
  const run = fixture(values.args, { argumentValues: values });
  await formatPrintf(run.context);
  assert.deepEqual(Buffer.concat(run.chunks), Buffer.from([91, 255, 0, 32, 32, 32, 93, 195, 169, 0]));
});

test("sink failure is propagated once and stops formatting", async () => {
  const reason = new Error("sink failed");
  let writes = 0, assigned = false;
  const run = fixture(["%s%n", "x".repeat(20000), "count"], {
    stdout: { async write() { writes++; throw reason; } },
  });
  await assert.rejects(formatPrintf(run.context, undefined, async () => { assigned = true; }), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(assigned, false);
});

test("downstream closure remains quiet status 141", async () => {
  const run = fixture(["[%s]", "a", "b"], {
    stdout: { async write() { throw new FsError("EPIPE"); } },
  });
  assert.equal((await createPrintfCommand().execute(run.context)).exitCode, 141);
  assert.deepEqual(run.diagnostics, []);
});

test("cancellation during staging releases memory without publishing the batch", async () => {
  const controller = new AbortController(), reason = new Error("cancelled");
  let retained = 0, checks = 0;
  const run = fixture(["[%s]", ...Array<string>(10000).fill("x")], {
    signal: controller.signal,
    checkBudget() { if (++checks === 100) controller.abort(reason); },
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
  });
  await assert.rejects(formatPrintf(run.context), error => error === reason);
  assert.equal(retained, 0);
  assert.equal(run.chunks.length, 0);
});

test("empty conversions still cooperate with host cancellation", async () => {
  const controller = new AbortController(), reason = new Error("cancelled");
  const run = fixture(["%s", ...Array<string>(10000).fill("")], { signal: controller.signal });
  const timer = setImmediate(() => { controller.abort(reason); });
  try { await assert.rejects(formatPrintf(run.context), error => error === reason); }
  finally { clearImmediate(timer); }
  assert.equal(run.chunks.length, 0);
});

test("memory refusal happens before staging or writing bytes", async () => {
  const reason = new Error("memory quota");
  const run = fixture(["[%s]", "x"], { memoryBudget: { reserve() { throw reason; } } });
  await assert.rejects(formatPrintf(run.context), error => error === reason);
  assert.equal(run.chunks.length, 0);
});

test("backpressure stops formatting, and a failed flush releases its reservation", async () => {
  let entered!: () => void, resume!: () => void;
  const blocked = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  let checks = 0, writes = 0, retained = 0;
  const reason = new Error("destination stopped");
  const run = fixture(["[%s]", ...Array<string>(10000).fill("abcdefgh")], {
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    stdout: { async write(bytes) {
      assert.equal(bytes.length, 16384);
      writes++;
      entered();
      await release;
      throw reason;
    } },
  });
  const pending = assert.rejects(formatPrintf(run.context), error => error === reason);
  await blocked;
  const stoppedAt = checks;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(checks, stoppedAt);
  assert.ok(retained > 0);
  resume();
  await pending;
  assert.equal(writes, 1);
  assert.equal(retained, 0);
});

test("pipeline output keeps streaming fragment boundaries", async () => {
  const consumer = new AbortController();
  const reason = new FsError("EPIPE");
  const chunks: string[] = [];
  const write = async (bytes: Uint8Array) => {
    consumer.signal.throwIfAborted();
    chunks.push(Buffer.from(bytes).toString());
    consumer.abort(reason);
  };
  const run = fixture(["[%s]", "a", "b"], {
    stdout: Object.assign({ write, ownedOutput: { consumerClosed: consumer.signal, write } }, { isPipeStage: true }),
  });
  assert.equal((await createPrintfCommand().execute(run.context)).exitCode, 141);
  assert.deepEqual(chunks, ["["]);
  assert.deepEqual(run.diagnostics, []);
});


test("localized output counts separator bytes before assignments and quota checks", async () => {
  const run = fixture(["%'d%n", "1234567", "count"], {env: {LC_NUMERIC: "fr_FR.UTF-8"}});
  const counts: number[] = [];
  assert.equal((await formatPrintf(run.context, undefined, async (_name, count) => { counts.push(count); })).exitCode, 0);
  assert.equal(run.text(), "1\u202f234\u202f567");
  assert.deepEqual(counts, [13]);
  assert.deepEqual(run.diagnostics, []);

  const registerCleanup = () => {};
  const reason = new Error("parent output quota");
  const budget = {sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => 12};
  filesystemOutputBudgets.set(registerCleanup, budget);
  const limited = fixture(["%'d", "1234567"], {registerCleanup, env: {LC_NUMERIC: "fr_FR.UTF-8"},
    stdout: {async write(bytes) { if (bytes.length > 12) throw reason; }} });
  await assert.rejects(formatPrintf(limited.context), error => error === reason);
});
