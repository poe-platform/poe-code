import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { createTsortCommand } from "./index.js";
import { Budget, type TsortLimits } from "./internal.js";

function chain(edges: number) {
  const names = Array.from({ length: edges + 1 }, (_, i) => `n${String(i).padStart(5, "0")}`);
  return { input: names.slice(1).map((name, i) => `${names[i]} ${name}\n`).join(""), output: names.join("\n") + "\n" };
}

async function run(input: string, limits: Partial<TsortLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from(input));
  const handles = new Set<Awaited<ReturnType<typeof fs.open>>>();
  const open = fs.open.bind(fs), release = fs.release.bind(fs);
  fs.open = async (...args) => {
    const handle = await open(...args);
    handles.add(handle);
    return handle;
  };
  const openReadRange = fs.openReadRange?.bind(fs);
  if (openReadRange) fs.openReadRange = async (...args) => {
    const handle = await openReadRange(...args);
    handles.add(handle);
    return handle;
  };
  const openSnapshot = fs.openSnapshot?.bind(fs);
  if (openSnapshot) fs.openSnapshot = async (...args) => {
    const handle = await openSnapshot(...args);
    handles.add(handle);
    return handle;
  };
  fs.release = async (...args) => {
    await release(...args);
    assert.ok(handles.delete(args[1]), "each input handle is released exactly once");
  };
  const chunks: Buffer[] = [];
  let stderr = "";
  try {
    const result = await createTsortCommand({ limits }).execute({
      command: "tsort", args: ["/input"], cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(chunk) { chunks.push(Buffer.from(chunk)); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
      ...overrides,
    });
    return { ...result, stdout: Buffer.concat(chunks).toString(), stderr, writes: chunks.length };
  } finally {
    try { assert.equal(handles.size, 0, "command must release every input handle"); }
    finally { await fs.destroy(); }
  }
}

for (const edges of [100, 1000, 3000]) {
  test(`finite buffer batches a uniquely ordered ${edges}-edge chain`, async () => {
    const { input, output } = chain(edges);
    const baseline = await run(input);
    const finite = await run(input, { maxBufferedBytes: 8 * 1024 * 1024 });
    assert.equal(finite.exitCode, 0, finite.stderr);
    assert.equal(finite.stderr, "");
    // A chain has one possible topological order, also the recorded GNU tsort order.
    assert.equal(finite.stdout, output);
    assert.equal(finite.stdout, baseline.stdout);
    assert.ok(finite.writes <= Math.ceil(output.length / 16380), `${finite.writes} writes`);
  });
}

for (const limit of [0, 6, 7, 8, 98, 100, 706, 707]) {
  test(`parent output allowance ${limit} preserves complete accepted nodes`, async () => {
    const { input, output } = chain(100);
    const reason = new Error("parent output allowance exceeded");
    const registerCleanup = () => {};
    let stdout = "";
    const shellBudget = { sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => limit - stdout.length };
    filesystemOutputBudgets.set(registerCleanup, shellBudget);
    const pending = run(input, { maxBufferedBytes: 8 * 1024 * 1024 }, {
      registerCleanup,
      stdout: { async write(chunk) {
        if (chunk.length > shellBudget.remainingBytes()) throw reason;
        stdout += Buffer.from(chunk).toString();
      } },
      stderr: { async write() { assert.fail("parent refusal must propagate unchanged"); } },
    });
    if (limit < output.length) await assert.rejects(pending, error => error === reason);
    else assert.equal((await pending).exitCode, 0);
    assert.equal(stdout, output.slice(0, Math.floor(limit / 7) * 7));
  });
}

for (const maxBufferedBytes of [1, 25000, 25239, 25261, 25282, 26000]) {
  test(`graph and queued output share a ${maxBufferedBytes}-byte allowance`, async () => {
    const { input, output } = chain(100);
    const result = await run(input, { maxBufferedBytes });
    const fits = maxBufferedBytes >= 25261;
    assert.equal(result.exitCode, fits ? 0 : 1);
    assert.equal(result.stderr, fits ? "" : "tsort: buffered bytes limit exceeded\n");
    assert.equal(result.stdout, fits ? output : "");
    if (fits) assert.ok(result.writes > 1, "the complete output cannot fit alongside the graph");
  });
}

test("command output refusal flushes the accepted nodes", async () => {
  const { input, output } = chain(100);
  const result = await run(input, { maxBufferedBytes: 8 * 1024 * 1024, maxOutputBytes: 100 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, output.slice(0, 98));
  assert.equal(result.stderr, "tsort: output bytes limit exceeded\n");
});

test("hosts without remaining-byte observation preserve parent-admitted prefixes", async () => {
  const { input, output } = chain(100);
  const registerCleanup = () => {};
  filesystemOutputBudgets.set(registerCleanup, { sinkBudget: sink => sink });
  const reason = new Error("parent refusal");
  let stdout = "";
  await assert.rejects(run(input, { maxBufferedBytes: 8 * 1024 * 1024 }, {
    registerCleanup,
    stdout: { async write(chunk) {
      if (stdout.length + chunk.length > 100) throw reason;
      stdout += Buffer.from(chunk).toString();
    } },
  }), error => error === reason);
  assert.equal(stdout, output.slice(0, 98));
});

for (const [input, stdout, stderr] of [
  ["a b b a c d", "c\nd\na\nb\n", "tsort: /input: input contains a loop:\ntsort: a\ntsort: b\n"],
  ["a b c", "", "tsort: /input: input contains an odd number of tokens\n"],
] as const) {
  test(`finite batching preserves diagnostics for ${input}`, async () => {
    const events: string[] = [];
    const result = await run(input, { maxBufferedBytes: 8 * 1024 * 1024 }, {
      stdout: { async write(chunk) { events.push(`out:${Buffer.from(chunk).toString()}`); } },
      stderr: { async write(chunk) { events.push(`err:${Buffer.from(chunk).toString()}`); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(events.filter(event => event.startsWith("out:")).map(event => event.slice(4)).join(""), stdout);
    assert.equal(events.filter(event => event.startsWith("err:")).map(event => event.slice(4)).join(""), stderr);
    if (stdout) {
      assert.ok(events[0]!.startsWith("out:c\n"));
      assert.ok(events.at(-1)!.startsWith("out:"));
    }
  });
}

for (const failure of ["caller", "consumer", "sink"] as const) {
  test(`batched writes drain backpressure and clean up after ${failure} failure`, async () => {
    const { input, output } = chain(3000);
    const caller = new AbortController(), consumer = new AbortController();
    const reason = new Error("output stopped");
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    let writes = 0, settled = false, inputClosed = false;
    const pending = run(input, { maxBufferedBytes: 8 * 1024 * 1024 }, {
      args: [], signal: caller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield Buffer.from(input); }
        finally { inputClosed = true; }
      } },
      stdout: {
        async write() { assert.fail("must use the owned sink"); },
        ownedOutput: {
          consumerClosed: consumer.signal,
          async write(chunk) {
            writes++;
            assert.ok(chunk.length > 7 && chunk.length <= 16384);
            assert.equal(Buffer.from(chunk).toString(), output.slice(0, chunk.length));
            enter();
            await release;
            if (failure === "sink") throw reason;
          },
        },
      },
    });
    void pending.then(() => { settled = true; }, () => { settled = true; });
    const rejected = assert.rejects(pending, error => error === reason);
    await entered;
    try {
      assert.equal(writes, 1);
      assert.equal(inputClosed, true);
      if (failure === "caller") caller.abort(reason);
      if (failure === "consumer") consumer.abort(reason);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(settled, false, "the in-flight write must drain before returning");
    } finally { resume(); }
    await rejected;
    assert.equal(writes, 1);
  });
}

test("work refusal publishes the accepted prefix", async () => {
  const { input, output } = chain(100);
  const result = await run(input, { maxBufferedBytes: 8 * 1024 * 1024, maxWork: 8000 }, { args: [] });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, output.slice(0, 308));
  assert.equal(result.stderr, "tsort: work limit exceeded\n");
});

test("cancellation discards and releases queued output before any sink call", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel queued output");
  const retain = Budget.prototype.retain;
  let queued = 0;
  t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number) {
    retain.call(this, amount);
    // Each six-byte chain name plus newline reserves 21 bytes for output.
    if (amount === 21) { queued += amount; queueMicrotask(() => controller.abort(reason)); }
    if (amount < 0 && queued) queued += amount;
  });
  await assert.rejects(run(chain(100).input, { maxBufferedBytes: 8 * 1024 * 1024 }, {
    signal: controller.signal,
    stdout: { async write() { assert.fail("queued output must not be published after cancellation"); } },
  }), error => error === reason);
  assert.equal(queued, 0);
});

for (const maxBufferedBytes of [Infinity, 8 * 1024 * 1024]) {
  test(`initial independent nodes retain native FIFO order with buffer ${maxBufferedBytes}`, async () => {
    const result = await run("a b z z\n", { maxBufferedBytes });
    assert.deepEqual(result, { exitCode: 0, stdout: "a\nz\nb\n", stderr: "", writes: 1 });
  });
}
