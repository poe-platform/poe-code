import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPrCommand } from "./command.js";
import { Budget, type PrLimits } from "./internal.js";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";

const rows = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(5, "0")} alpha beta gamma\n`);

async function run(args: readonly string[], input: string, limits: Partial<PrLimits>, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from(input));
  const chunks: Buffer[] = [];
  let stderr = "";
  try {
    const result = await createPrCommand({ limits }).execute({
      command: "pr", args, cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(chunk) { chunks.push(Buffer.from(chunk)); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
      ...overrides,
    });
    return { ...result, stdout: Buffer.concat(chunks).toString(), stderr, writes: chunks.length };
  } finally { await fs.destroy(); }
}

// SHA-256 of complete recorded GNU pr output for the 1,000-row fixture.
for (const [args, digest] of [
  [["-t"], "7f8ec6a0a3f6f376a72b561b43144b6d7bf802beadeec7e43a786bf98b14123d"],
  [["-t", "-n"], "e83f6f87ff7b5fb5502c5be0e3ff9ff70291e5ca6d719613564fdb6e05404635"],
  [["-t", "-2", "-a"], "dda7c4ad1a460a545f8ffab0398e7be24ab101fa723a7402694a9700af4f1f59"],
  [["-t", "-3"], "12e1411e98a2ebf5ce62b314fd64369e7390f930693dc7ae8eb557c17476ba9a"],
  [["-t", "-m", "/input", "-"], "d3c3bd7ff424f0681b3e1542e0e721ea22dd2d90e2371846950d2e84f54c19fd"],
] as const) {
  test(`finite buffer batches small rows: ${args.join(" ")}`, async () => {
    const input = rows.join("");
    const baseline = await run(args, input, {});
    const finite = await run(args, input, { maxBufferedBytes: 8 * 1024 * 1024 });
    assert.equal(finite.exitCode, 0, finite.stderr);
    assert.equal(finite.stderr, "");
    assert.equal(finite.stdout, baseline.stdout);
    assert.equal(createHash("sha256").update(finite.stdout).digest("hex"), digest);
    if (args.length === 1) assert.equal(finite.stdout, input);
    assert.ok(finite.writes <= 12 && finite.writes <= baseline.writes + 1, `${finite.writes} writes versus ${baseline.writes} unbounded`);
  });
}

for (const maxBufferedBytes of [1, 64, 256, 4096, 8192, 16384, 32768, 49151, 65536]) {
  test(`buffer admission at ${maxBufferedBytes} bytes`, async () => {
    const input = rows.slice(0, 100).join("");
    const result = await run(["-t"], input, { maxBufferedBytes });
    assert.equal(result.exitCode, maxBufferedBytes < input.length ? 1 : 0);
    assert.equal(result.stderr, maxBufferedBytes < input.length ? "pr: buffered bytes limit exceeded\n" : "");
    assert.equal(result.stdout, maxBufferedBytes < input.length ? "" : input);
  });
}

for (const limits of [{ maxOutputBytes: 100 }, { maxWork: 500 }]) {
  test(`accepted rows survive command quota refusal: ${JSON.stringify(limits)}`, async () => {
    const result = await run(["-t"], rows.slice(0, 100).join(""), { maxBufferedBytes: 8 * 1024 * 1024, ...limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `pr: ${"maxWork" in limits ? "work" : "output bytes"} limit exceeded\n`);
    assert.ok(result.stdout.length > 0);
    assert.equal(result.stdout, rows.join("").slice(0, result.stdout.length));
    assert.ok(result.stdout.endsWith("\n"));
    if ("maxOutputBytes" in limits) assert.equal(result.stdout, rows.slice(0, 4).join(""));
  });
}

for (const limit of [0, 22, 23, 24, 92, 100, 2299, 2300]) {
  test(`parent output allowance ${limit} preserves accepted rows`, async () => {
    const reason = new Error("parent output allowance exceeded");
    const registerCleanup = () => {};
    let stdout = "";
    const shellBudget = { sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => limit - stdout.length };
    filesystemOutputBudgets.set(registerCleanup, shellBudget);
    const pending = run(["-t"], rows.slice(0, 100).join(""), { maxBufferedBytes: 8 * 1024 * 1024 }, {
      registerCleanup,
      stdout: { async write(bytes) {
        if (bytes.length > shellBudget.remainingBytes()) throw reason;
        stdout += Buffer.from(bytes).toString();
      } },
      stderr: { async write() { assert.fail("parent refusal must propagate unchanged"); } },
    });
    if (limit < 2300) await assert.rejects(pending, error => error === reason);
    else assert.equal((await pending).exitCode, 0);
    assert.equal(stdout, rows.slice(0, Math.floor(limit / 23)).join(""));
  });
}

test("older hosts without remaining-byte observation keep admitted prefixes", async () => {
  const registerCleanup = () => {};
  filesystemOutputBudgets.set(registerCleanup, { sinkBudget: sink => sink });
  const result = await run(["-t"], rows.slice(0, 100).join(""), { maxBufferedBytes: 8 * 1024 * 1024 }, { registerCleanup });
  assert.equal(result.exitCode, 0);
  assert.equal(result.writes, 100);
});

for (const limits of [{ maxOutputBytes: 100000 }, { maxWork: 1000000 }]) {
  test(`nonbinding quota retains batching: ${JSON.stringify(limits)}`, async () => {
    const result = await run(["-t"], rows.join(""), { maxBufferedBytes: 8 * 1024 * 1024, ...limits });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, rows.join(""));
    assert.equal(result.writes, 2);
  });
}

for (const maxBufferedBytes of [32768, 49151, 65536]) {
  for (const args of [["-t"], ["-t", "-2", "-a", "-J"], ["-t", "-2", "-J"], ["-l12", "-h", "header", "-o100"]]) {
    test(`variable rows leave rendering capacity: ${maxBufferedBytes}, ${args.join(" ")}`, async () => {
      const input = rows.slice(0, 20).join("") + "x".repeat(8193) + "\n" + rows.slice(0, 20).join("");
      const registerCleanup = () => {};
      filesystemOutputBudgets.set(registerCleanup, { sinkBudget: sink => sink });
      const baseline = await run(args, input, { maxBufferedBytes }, { registerCleanup });
      const result = await run(args, input, { maxBufferedBytes });
      assert.equal(result.exitCode, baseline.exitCode, result.stderr);
      assert.equal(result.stderr, baseline.stderr);
      assert.equal(result.stdout, baseline.stdout);
    });
  }
}

for (const failure of ["consumer", "cancel", "sink"] as const) {
  test(`batched output respects backpressure and cleans up after ${failure}`, async t => {
    const caller = new AbortController(), consumer = new AbortController();
    const reason = new Error("destination stopped");
    let resident = 0, peak = 0, supplied = 0, retired = false, writes = 0;
    const retain = Budget.prototype.retain;
    t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number) {
      retain.call(this, amount);
      resident += amount;
      peak = Math.max(peak, resident);
    });
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    const input = rows.join("").repeat(100);
    const pending = run(["-t"], "", { maxBufferedBytes: 8 * 1024 * 1024 }, {
      signal: caller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try {
          for (let offset = 0; offset < input.length; offset += 16384) {
            const chunk = Buffer.from(input.slice(offset, offset + 16384));
            supplied += chunk.length;
            yield chunk;
          }
        } finally { retired = true; }
      } },
      stdout: {
        async write() { assert.fail("must use owned sink"); },
        ownedOutput: {
          consumerClosed: consumer.signal,
          async write(bytes) {
            assert.equal(++writes, 1);
            assert.ok(bytes.length <= 16384);
            assert.equal(Buffer.from(bytes).toString().split("\n")[0], rows[0]!.trimEnd());
            enter();
            await release;
            if (failure === "consumer") consumer.abort(reason);
            else if (failure === "cancel") caller.abort(reason);
            else throw reason;
          },
        },
      },
    });
    const rejected = assert.rejects(pending, error => error === reason);
    await entered;
    const stoppedAt = supplied;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(supplied, stoppedAt, "backpressure must stop input consumption");
    assert.ok(supplied <= 32768, `read ${supplied} bytes before consumer closure`);
    resume();
    await rejected;
    assert.equal(retired, true);
    assert.equal(resident, 0);
    assert.ok(peak <= 131072, `retained ${peak} bytes`);
  });
}

test("cancellation releases output still waiting in the batch", async t => {
  const caller = new AbortController(), reason = new Error("cancel queued output");
  let resident = 0, emitted = false, retired = false;
  const retain = Budget.prototype.retain, emit = Budget.prototype.emitted, checkpoint = Budget.prototype.checkpointWork;
  t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number) {
    retain.call(this, amount);
    resident += amount;
  });
  t.mock.method(Budget.prototype, "emitted", function (this: Budget, amount: number, diagnostic: boolean) {
    emit.call(this, amount, diagnostic);
    emitted ||= !diagnostic;
  });
  t.mock.method(Budget.prototype, "checkpointWork", function (this: Budget) {
    if (emitted) caller.abort(reason);
    return checkpoint.call(this);
  });
  await assert.rejects(run(["-t"], "", { maxBufferedBytes: 8 * 1024 * 1024 }, {
    signal: caller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { yield Buffer.from(rows.slice(0, 100).join("")); }
      finally { retired = true; }
    } },
    stdout: { async write() { assert.fail("cancelled batch must not be written"); } },
    stderr: { async write() { assert.fail("cancellation must propagate unchanged"); } },
  }), error => error === reason);
  assert.equal(retired, true);
  assert.equal(resident, 0);
});
