import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { RandomIntegers } from "./random.js";

function context(): CommandContext {
  return { command: "shuf", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} } };
}

for (const sync of [false, true]) test(`secure entropy preserves exact BigInt sampling (${sync ? "sync" : "async"})`, async t => {
  let calls = 0;
  t.mock.method(globalThis.crypto, "getRandomValues", (bytes: Uint8Array) => {
    assert.ok(bytes instanceof Uint8Array);
    assert.equal(bytes.length, 4096);
    calls++;
    bytes.fill(0);
    bytes.set([255, 7]); // Reject 255 for size 10; accept 7.
    return bytes;
  });
  const random = new RandomIntegers(context(), undefined);
  const choose = (size: bigint) => sync ? random.chooseSync(size) : random.choose(size);
  assert.equal(await choose(1n), 0n);
  assert.equal(calls, 0);
  assert.equal(await choose(10n), 7n);
  await random.close();

  t.mock.restoreAll();
  t.mock.method(globalThis.crypto, "getRandomValues", (bytes: Uint8Array) => {
    bytes.fill(255); bytes[7] = 254;
    return bytes;
  });
  const wide = new RandomIntegers(context(), undefined);
  assert.equal(await (sync ? wide.chooseSync((1n << 64n) - 1n) : wide.choose((1n << 64n) - 1n)), (1n << 64n) - 2n);
  await wide.close();
});

test("default entropy refills securely and clears its owned buffer on close", async t => {
  const buffers: Uint8Array[] = [];
  t.mock.method(globalThis.crypto, "getRandomValues", (bytes: Uint8Array) => {
    buffers.push(bytes); bytes.fill(buffers.length); return bytes;
  });
  const random = new RandomIntegers(context(), undefined);
  for (let i = 0; i < 4097; i++) assert.equal(random.chooseSync(256n), i < 4096 ? 1n : 2n);
  assert.equal(buffers.length, 2);
  await random.close();
  assert.ok(buffers.every(bytes => bytes.every(byte => byte === 0)));
});

test("explicit entropy uses only the supplied VFS and never Web Crypto", async t => {
  t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("ambient entropy accessed"); });
  const ctx = context();
  await writeFuseFile(ctx.fs, "/entropy", Uint8Array.of(255, 7));
  const random = new RandomIntegers(ctx, "/entropy");
  await random.open();
  assert.equal(await random.choose(10n), 7n);
  await assert.rejects(random.choose(1n << 32n), /end of file/);
  await random.close();
});

test("entropy failure never exposes partial bytes on retry", async t => {
  const failure = new Error("secure entropy unavailable");
  t.mock.method(globalThis.crypto, "getRandomValues", (bytes: Uint8Array) => { bytes.fill(42); throw failure; });
  const random = new RandomIntegers(context(), undefined);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(() => random.chooseSync(256n), error => error === failure);
  }
  await random.close();
});

for (const size of [0, 1, 2, 10, 255, 256, 257, 65535, 65536, 65537]) {
  test(`dense permutation matches seeded BigInt draws at size ${size}`, async () => {
    const ctx = context();
    const bytes = new Uint8Array(200000);
    let seed = 123456789;
    for (let i = 0; i < bytes.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      bytes[i] = seed >>> 24;
    }
    await writeFuseFile(ctx.fs, "/entropy", bytes);
    const reference = new RandomIntegers(ctx, "/entropy");
    const random = new RandomIntegers(ctx, "/entropy");
    await reference.open();
    await random.open();
    const count = size;
    const expected = Uint32Array.from({ length: size }, (_, i) => i);
    for (let i = 0; i < count; i++) {
      const chosen = i + Number(await reference.choose(BigInt(size - i)));
      [expected[i], expected[chosen]] = [expected[chosen]!, expected[i]!];
    }
    const actual = new Uint32Array(size);
    await random.fillDense(actual, count);
    assert.deepEqual(actual.subarray(0, count), expected.subarray(0, count));
    await reference.close();
    await random.close();
  });
}

test("dense permutation preserves rejection and depletion diagnostics", async () => {
  const ctx = context();
  await writeFuseFile(ctx.fs, "/entropy", Uint8Array.of(255, 7));
  const random = new RandomIntegers(ctx, "/entropy");
  await random.open();
  const ids = new Uint32Array(10);
  await assert.rejects(random.fillDense(ids, 10), /shuf: .*entropy.*: end of file/);
  assert.equal(ids[0], 7);
  await random.close();
});

for (const rejection of [false, true]) test(`dense permutation yields for cancellation (${rejection ? "rejections" : "draws"})`, async () => {
  const controller = new AbortController();
  const ctx = { ...context(), signal: controller.signal };
  await writeFuseFile(ctx.fs, "/entropy", new Uint8Array(65536).fill(rejection ? 255 : 0));
  const random = new RandomIntegers(ctx, "/entropy");
  await random.open();
  const reason = new Error("cancel dense permutation");
  const timer = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(random.fillDense(new Uint32Array(rejection ? 10 : 10000), rejection ? 10 : 10000), error => error === reason);
  } finally {
    clearImmediate(timer);
    await random.close();
  }
});
