import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem, readFuseFile, statFusePath, type FuseDescriptorSource } from "@poe-code/safe-fs/runtime-core";
import { run, seed } from "./test-helpers.js";

type Descriptor = Awaited<ReturnType<FuseDescriptorSource["open"]>>;

function device(read: Descriptor["read"]) {
  const calls = { opens: 0, releases: 0, reads: 0 };
  const stat = { type: "character" as const, size: 0n };
  const source: FuseDescriptorSource = {
    identity: {}, async getattr() { return stat; }, async access() {},
    async open(options) {
      assert.equal(options?.access, "read");
      assert.equal(options?.special, "character");
      calls.opens++;
      return {
        async getattr() { return stat; },
        async read(offset, size, options) {
          assert.equal(size, 65536);
          calls.reads++;
          return read(offset, size, options);
        },
        async release() { calls.releases++; },
      };
    },
  };
  const backing = createMemoryFuseFileSystem();
  return { calls, backing, fs: createDeviceFuseFileSystem(backing, new Map([[3, source]])) };
}

test("install creates an empty regular file with the requested mode from virtual /dev/null", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createDeviceFuseFileSystem(backing, undefined, "null");
  try {
    assert.deepEqual(await run(["-m640", "/dev/null", "/target"], fs), { exitCode: 0, stdout: "", stderr: "" });
    const target = await statFusePath(backing, "/target");
    assert.equal(target.type, "file");
    assert.equal(target.size, 0n);
    assert.equal(target.mode! & 0o7777, 0o640);
  } finally { await fs.destroy(); }
});

test("install copies a finite character stream with bounded reads, yields and awaited writes", async () => {
  const payload = new Uint8Array(65537).fill(173);
  let writing = false, yielded = false;
  const { fs, backing, calls } = device(async (offset, size) => {
    assert.equal(writing, false, "source must wait for the previous sink write");
    if (offset === 0n) setImmediate(() => { yielded = true; });
    return payload.subarray(Number(offset), Number(offset) + size);
  });
  const tracked = { ...fs, async write(...args: Parameters<NonNullable<typeof fs.write>>) {
    assert.equal(yielded, true, "a full chunk must yield before publication");
    writing = true;
    await new Promise<void>(resolve => setImmediate(resolve));
    const count = await fs.write!(...args);
    writing = false;
    return count;
  } };
  try {
    const result = await run(["/dev/fd/3", "/target"], tracked);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(backing, "/target"), payload);
    assert.deepEqual(calls, { opens: 1, releases: 1, reads: 3 });
  } finally { await fs.destroy(); }
});

test("install leaves ordinary source opens without character admission", async () => {
  const fs = await seed();
  let opens = 0;
  const tracked = { ...fs, async open(...args: Parameters<typeof fs.open>) {
    assert.equal(args[1]?.special, undefined);
    opens++;
    return fs.open(...args);
  } };
  try {
    const result = await run(["/source", "/target"], tracked);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(opens, 1);
    assert.deepEqual(await readFuseFile(fs, "/target"), await readFuseFile(fs, "/source"));
  } finally { await fs.destroy(); }
});

for (const limit of [0, 3]) {
  test(`install bounds an endless virtual source at ${limit} bytes and releases it`, async () => {
    const { fs, backing, calls } = device(async () => Uint8Array.of(7, 8));
    try {
      const result = await run(["/dev/fd/3", "/target"], fs, { limits: { maxFileBytes: limit } });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("File too large"), result.stderr);
      assert.deepEqual(calls, { opens: 1, releases: 1, reads: limit === 0 ? 1 : 2 });
      if (limit === 0) await assert.rejects(statFusePath(backing, "/target"), { code: "ENOENT" });
      else assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(7, 8));
    } finally { await fs.destroy(); }
  });
}

test("install cancels a pending character read and releases the source once", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel virtual device copy");
  const { fs, backing, calls } = device(async (_offset, _size, options) => {
    const signal = options!.signal!;
    const pending = new Promise<Uint8Array>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    controller.abort(reason);
    return pending;
  });
  try {
    await assert.rejects(run(["/dev/fd/3", "/target"], fs, {}, { signal: controller.signal }), error => error === reason);
    assert.deepEqual(calls, { opens: 1, releases: 1, reads: 1 });
    await assert.rejects(statFusePath(backing, "/target"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});
