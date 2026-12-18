import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";
import { evalSyncDd } from "./sync.js";

for (const path of ["/dev/null", "/dev/zero"]) {
  test(`sync dd reads ordinary bytes at ${path} through the filesystem`, (t) => {
    const files = new Map([[path, bytes("abc")]]);
    const read = t.mock.fn((name: string) => files.get(name));
    assert.equal(evalSyncDd(undefined, [`if=${path}`, "bs=1", "count=1", "status=none"], read), "a");
    assert.deepEqual(read.mock.calls.map(call => call.arguments), [[path]]);
  });

  test(`sync dd declines missing ${path} so normal execution reports the failure`, async (t) => {
    const files = new Map<string, Uint8Array>();
    const read = t.mock.fn((name: string) => files.get(name));
    const args = [`if=${path}`, "bs=1", "count=1", "status=none"];
    assert.equal(evalSyncDd(undefined, args, read), undefined);
    assert.equal(read.mock.callCount(), 1);
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes("No such file or directory"));
  });

  test(`sync dd writes ordinary files at ${path} through the filesystem`, () => {
    const files = new Map([[path, bytes("original")]]);
    assert.equal(evalSyncDd(bytes("abc"), [`of=${path}`, "status=none"],
      name => files.get(name), (name, data) => { files.set(name, data); return true; }), "");
    assert.deepEqual(files.get(path), bytes("abc"));
    assert.equal(evalSyncDd(bytes("x"), [`of=${path}`, "bs=1", "seek=1", "conv=notrunc", "status=none"],
      name => files.get(name), (name, data) => { files.set(name, data); return true; }), "");
    assert.deepEqual(files.get(path), bytes("axc"));
  });

  test(`sync dd declines unavailable filesystem capabilities for ${path}`, (t) => {
    assert.equal(evalSyncDd(undefined, [`if=${path}`, "count=1", "status=none"]), undefined);
    assert.equal(evalSyncDd(bytes("a"), [`of=${path}`, "status=none"]), undefined);
    const write = t.mock.fn(() => false);
    assert.equal(evalSyncDd(bytes("a"), [`of=${path}`, "status=none"], undefined, write), undefined);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(evalSyncDd(bytes("a"), [`of=${path}`, "conv=notrunc", "status=none"], undefined, write), undefined);
    assert.equal(write.mock.callCount(), 1);
  });
}

test("sync dd leaves unbounded devices to the normal driver without allocating zeros", (t) => {
  const allocations: unknown[] = [];
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      allocations.push(args[0]);
      return Reflect.construct(target, args);
    },
  }));
  for (const count of [[], ["count=1"], ["count=9223372036854775807"]]) {
    assert.equal(evalSyncDd(undefined, ["if=/dev/zero", "bs=1", "status=none", ...count], () => undefined), undefined);
  }
  assert.deepEqual(allocations, []);
});

test("normal dd retains explicitly mounted null and bounded zero device behavior", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createDeviceFuseFileSystem(backing);
  try {
    const empty = await run(["if=/dev/null", "status=none"], undefined, { fs });
    assert.deepEqual(empty, { exitCode: 0, stdout: bytes(""), stderr: "" });
    const zero = await run(["if=/dev/zero", "bs=2", "count=3", "status=none"], undefined, { fs });
    assert.deepEqual(zero, { exitCode: 0, stdout: new Uint8Array(6), stderr: "" });
    const discarded = await run(["of=/dev/null", "status=none"], bytes("abc"), { fs });
    assert.deepEqual(discarded, { exitCode: 0, stdout: bytes(""), stderr: "" });
  } finally {
    await fs.destroy();
    await backing.destroy();
  }
});
