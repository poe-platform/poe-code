import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createOutputOperation, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, settings } from "./internal.js";
import { Lifecycle, Reader, Writer } from "./io.js";

function setup(t: TestContext, maxBufferedBytes: number, publish: (bytes: Uint8Array) => Promise<void>) {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "dos2unix", args: ["-q"], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource("ABCD"),
    stdout: { write: publish }, stderr: { async write() {} },
  };
  const output = createOutputOperation(context, context.stdout);
  const admission = { closed: false };
  const budget = new Budget(context, settings({ limits: { chunkSize: 4, maxBufferedBytes } }), output.signal, context.signal, admission);
  const life = new Lifecycle(budget, output, context.stdout, context.signal, admission);
  t.after(async () => { await output.close(); await fs.destroy(); });
  return { budget, life, writer: new Writer(life, publish) };
}

test("flush rejects an unbudgeted copy before allocation or publication", async t => {
  const { writer } = setup(t, 4, async () => assert.fail("inadmissible output published"));
  await writer.put(65);
  await writer.put(66);
  await writer.put(67);
  const slice = t.mock.method(Uint8Array.prototype, "slice");
  await assert.rejects(async () => writer.put(68), /buffered bytes limit exceeded/);
  assert.equal(slice.mock.callCount(), 0);
});

test("an exact sufficient budget preserves emitted bytes across buffer reuse", async t => {
  const chunks: Uint8Array[] = [];
  const { budget, writer } = setup(t, 8, async bytes => { chunks.push(bytes); });
  for (const byte of new TextEncoder().encode("ABCDEFGHI")) await writer.put(byte);
  await writer.flush();
  assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), ["ABCD", "EFGH", "I"]);
  budget.retain(4);
  budget.retain(-4);
});

for (const reject of [false, true]) {
  test(`pending flush stays charged until sink settlement: reject=${reject}`, async t => {
    let resolve!: () => void;
    let fail!: (reason: Error) => void;
    const sink = new Promise<void>((accept, reject) => { resolve = accept; fail = reject; });
    const reason = new Error("sink rejected");
    const { budget, writer } = setup(t, 6, () => sink);
    await writer.put(65);
    await writer.put(66);
    const flush = writer.flush();
    try {
      assert.throws(() => budget.retain(1), /buffered bytes limit exceeded/);
    } finally {
      if (reject) fail(reason);
      else resolve();
      if (reject) await assert.rejects(flush, error => error === reason);
      else await flush;
    }
    budget.retain(2);
    budget.retain(-2);
    writer.release();
    budget.retain(6);
    budget.retain(-6);
  });
}

test("a synchronously throwing sink releases its copy charge", async t => {
  const reason = new Error("sink threw");
  const { budget, writer } = setup(t, 8, () => { throw reason; });
  await writer.put(65);
  await assert.rejects(writer.flush(), error => error === reason);
  budget.retain(4);
  budget.retain(-4);
});

for (const maxBufferedBytes of [96, 100]) {
  test(`flush shares the budget with arguments and the owned reader chunk: ${maxBufferedBytes}`, async t => {
    const chunks: Uint8Array[] = [];
    const { budget, life, writer } = setup(t, maxBufferedBytes, async bytes => { chunks.push(bytes); });
    await budget.arguments(); // 64-byte argument slot plus 2 * 12 bytes for "-q".
    const reader = new Reader(life);
    await reader.open();
    for (let index = 0; index < 3; index++) await writer.put(await reader.get());
    const last = await reader.get();
    if (maxBufferedBytes === 96) {
      await assert.rejects(async () => writer.put(last), /buffered bytes limit exceeded/);
      assert.equal(chunks.length, 0);
    } else {
      await writer.put(last);
      assert.deepEqual(chunks, [new TextEncoder().encode("ABCD")]);
    }
  });
}
