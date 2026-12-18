import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem, type FuseDescriptorSource } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { deferred, proxyFs, run } from "./helpers.js";

type Descriptor = Awaited<ReturnType<FuseDescriptorSource["open"]>>;

function device(read: Descriptor["read"]) {
  const calls = { opens: 0, releases: 0, lengths: [] as number[], signals: [] as (AbortSignal | undefined)[] };
  const stat = { type: "character" as const, size: 0n };
  const source: FuseDescriptorSource = {
    identity: {}, async getattr() { return stat; }, async access() {},
    async open(options) {
      assert.equal(options?.special, "character");
      calls.opens++;
      return {
        async getattr() { return stat; },
        async read(offset, size, options) {
          calls.lengths.push(size);
          calls.signals.push(options?.signal);
          return read(offset, size, options);
        },
        async release() { calls.releases++; },
      };
    },
  };
  return { calls, fs: createDeviceFuseFileSystem(createMemoryFuseFileSystem(), new Map([[3, source]])) };
}

// file/libmagic 5.45 -s reads special-file content, ignoring the reported size.
for (const flag of ["-s", "--special-files"]) {
  test(`${flag} classifies the virtual null device as empty`, async () => {
    const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem(), undefined, "null");
    let releases = 0;
    const tracked = proxyFs(fs, {
      async release(...args: Parameters<typeof fs.release>) { releases++; await fs.release(...args); },
    });
    try {
      const metadata = await run(["-bi", "/dev/null"], {}, { fs: tracked });
      assert.equal(metadata.stdout, "inode/chardevice; charset=binary\n");
      assert.equal(releases, 0);
      const result = await run(["-bi", flag, "/dev/null"], {}, { fs: tracked });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "inode/x-empty; charset=binary\n");
      assert.equal(result.stderr, "");
      assert.equal(releases, 1);
    } finally { await fs.destroy(); }
  });

  test(`${flag} reads a finite descriptor despite its zero reported size`, async () => {
    const bytes = Buffer.from("%PDF-1.7\n");
    const { fs, calls } = device(async (offset, size) => bytes.subarray(Number(offset), Number(offset) + size));
    try {
      const result = await run(["-bi", flag, "/dev/fd/3"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "application/pdf; charset=binary\n");
      assert.equal(result.stderr, "");
      assert.equal(calls.lengths.length, 2);
      assert.equal(calls.opens, 1);
      assert.equal(calls.releases, 1);
    } finally { await fs.destroy(); }
  });
}

test("character devices remain metadata-only without special-files", async () => {
  const { fs, calls } = device(async () => { throw new Error("unexpected device read"); });
  try {
    for (const path of ["/dev/fd/3"]) {
      const result = await run(["-bi", path], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "inode/chardevice; charset=binary\n");
      assert.equal(result.stderr, "");
    }
    assert.equal(calls.opens, 0);
    assert.equal(calls.releases, 0);
  } finally { await fs.destroy(); }
});

for (const scenario of [
  { name: "input", limits: { maxInputBytes: 5, maxChunkBytes: 3 }, lengths: [3, 2, 1], exitCode: 1, stderr: "file: input limit exceeded\n" },
  { name: "sniff", limits: { maxSniffBytes: 5, maxChunkBytes: 3 }, lengths: [3, 2], exitCode: 0, stderr: "" },
  { name: "step before first read", limits: { maxSteps: 16 }, lengths: [], exitCode: 1, stderr: "file: step limit exceeded\n" },
]) {
  test(`special-file reads respect the ${scenario.name} allowance`, async () => {
    const { fs, calls } = device(async (_offset, size) => new Uint8Array(size).fill(65));
    try {
      const result = await run(["-bi", "-s", "/dev/fd/3"], { limits: scenario.limits }, { fs });
      assert.equal(result.exitCode, scenario.exitCode, result.stderr);
      assert.equal(result.stderr, scenario.stderr);
      assert.equal(result.stdout, scenario.exitCode ? "" : "text/plain; charset=us-ascii\n");
      assert.deepEqual(calls.lengths, scenario.lengths);
      assert.equal(calls.opens, 1);
      assert.equal(calls.releases, 1);
    } finally { await fs.destroy(); }
  });
}

test("special-file inspection stops at a conclusive prefix and cancels before releasing", async () => {
  const { fs, calls } = device(async (_offset, size) => {
    assert.equal(calls.lengths.length, 1, "must not drain a recognized device");
    const bytes = new Uint8Array(size);
    bytes.set(Buffer.from("%PDF-1.7\n"));
    return bytes;
  });
  try {
    const result = await run(["-bis", "/dev/fd/3"], { limits: { maxInputBytes: 33 } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "application/pdf; charset=binary\n");
    assert.deepEqual(calls.lengths, [33]);
    assert.equal(calls.signals[0]!.aborted, true);
    assert.equal(calls.releases, 1);
  } finally { await fs.destroy(); }
});

test("special-file cancellation reaches a pending descriptor read and releases it once", async () => {
  const started = deferred();
  const controller = new AbortController();
  const reason = new Error("cancel device inspection");
  const { fs, calls } = device(async (_offset, _size, options) => {
    started.resolve();
    return new Promise((_resolve, reject) => options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true }));
  });
  try {
    const running = run(["-bis", "/dev/fd/3"], {}, { fs, signal: controller.signal });
    const rejected = assert.rejects(running, error => error === reason);
    await started.promise;
    controller.abort(reason);
    await rejected;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls.signals[0]!.aborted, true);
    assert.equal(calls.releases, 1);
  } finally { await fs.destroy(); }
});

test("special-file read failures release once and preserve the error", async () => {
  const { fs, calls } = device(async () => { throw new FsError("EACCES", { message: "device denied" }); });
  try {
    const result = await run(["-bis", "/dev/fd/3"], {}, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "file: /dev/fd/3: EACCES: device denied\n");
    assert.equal(calls.releases, 1);
  } finally { await fs.destroy(); }
});

test("special-file deadlines abort pending reads and release the descriptor", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred();
  const { fs, calls } = device(async (_offset, _size, options) => {
    started.resolve();
    return new Promise((_resolve, reject) => options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true }));
  });
  try {
    const running = run(["-bis", "/dev/fd/3"], { limits: { maxDurationMs: 5 } }, { fs });
    const rejected = assert.rejects(running, { message: "time limit exceeded" });
    await started.promise;
    now = 5;
    t.mock.timers.tick(5);
    await rejected;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls.releases, 1);
  } finally { await fs.destroy(); }
});

test("special-file output limits stop before opening the next operand", async () => {
  const { fs, calls } = device(async () => new Uint8Array());
  try {
    const result = await run(["-bis", "/dev/fd/3", "/dev/fd/3"], { limits: { maxOutputBytes: 4 } }, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderrBytes.length <= 4);
    assert.equal(calls.opens, 1);
    assert.equal(calls.releases, 1);
  } finally { await fs.destroy(); }
});
