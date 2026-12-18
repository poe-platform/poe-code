import assert from "node:assert/strict";
import test from "node:test";
import { Budget } from "./internal.js";
import { run } from "./helpers.js";

const args = ["-f", "UTF-8", "-t", "UTF-8"];
const argumentBytes = args.length * 64 + 128 + args.reduce((sum, arg) => sum + arg.length * 8, 0);
const inputBytes = 512;
const liveBytes = argumentBytes + 256 + inputBytes + 32_768 + 256;

test("refuses an output copy before allocation when the live buffers fill the cap", async t => {
  const slice = Uint8Array.prototype.slice;
  let copies = 0, writes = 0;
  t.mock.method(Uint8Array.prototype, "slice", function (this: Uint8Array, start?: number, end?: number) {
    if (this.length === 32_768 && start === 0 && end === inputBytes) copies++;
    return slice.call(this, start, end);
  });
  const result = await run(args, new Uint8Array(inputBytes).fill(65), { limits: { maxBufferedBytes: liveBytes } }, {
    stdout: { async write() { writes++; } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: buffered bytes limit exceeded\n");
  assert.equal(copies, 0);
  assert.equal(writes, 0);
});

for (const outcome of ["success", "rejection", "caller cancellation", "consumer cancellation"] as const) {
  test(`accounts for the held output copy and releases it after ${outcome}`, async t => {
    const retain = Budget.prototype.retain;
    let retained = 0, peak = 0;
    t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number) {
      retain.call(this, amount);
      retained += amount;
      peak = Math.max(peak, retained);
    });
    const caller = new AbortController(), consumer = new AbortController();
    const reason = new Error(outcome);
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const writing = new Promise<void>(resolve => { entered = resolve; });
    t.after(release);
    const chunks: Uint8Array[] = [];
    let reads = 0, settled = false;
    const execution = run(args, undefined, { limits: { maxBufferedBytes: liveBytes + inputBytes } }, {
      signal: caller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        reads++; yield new Uint8Array(inputBytes).fill(65);
        reads++; yield new Uint8Array(inputBytes).fill(66);
      } },
      stdout: {
        async write() { assert.fail("must use owned output"); },
        ownedOutput: {
          consumerClosed: consumer.signal,
          async write(bytes) {
            chunks.push(bytes);
            entered();
            await held;
            if (outcome === "rejection") throw reason;
          },
        },
      },
    });
    void execution.then(() => { settled = true; }, () => { settled = true; });
    await writing;
    try {
      assert.equal(retained, liveBytes + inputBytes);
      assert.equal(reads, 1);
      assert.equal(settled, false);
      if (outcome === "caller cancellation") caller.abort(reason);
      if (outcome === "consumer cancellation") consumer.abort(reason);
      await Promise.resolve();
      assert.equal(retained, liveBytes + inputBytes);
      assert.equal(settled, false);
    } finally { release(); await execution.catch(() => {}); }
    if (outcome === "success") {
      const result = await execution;
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderrHex, "");
      assert.equal(chunks.length, 2);
      assert.deepEqual(chunks[1], new Uint8Array(inputBytes).fill(66));
    } else {
      await assert.rejects(execution, error => error === reason);
      assert.equal(chunks.length, 1);
      assert.equal(reads, 1);
    }
    assert.deepEqual(chunks[0], new Uint8Array(inputBytes).fill(65));
    assert.equal(peak, liveBytes + inputBytes);
    assert.equal(retained, argumentBytes);
  });
}
