import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";

for (const [operation, flags] of [
  ["write", []], ["write", ["conv=excl"]], ["write", ["conv=nocreat"]],
  ["append", ["oflag=append"]],
] as const) {
  for (const existing of [false, true]) {
    test(`dd refuses unavailable ${operation} before output mutation (${flags.join(",")}, existing=${existing})`, async () => {
      const backing = createMemoryFuseFileSystem();
      if (existing) await writeFuseFile(backing, "/out", bytes("keep"));
      const fs = new Proxy(backing, { get(target, key) {
        if (key === operation) return undefined;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const result = await run(["of=/out", "status=none", ...flags], bytes("XY"), { fs });
      assert.notEqual(result.exitCode, 0);
      if (existing) assert.deepEqual(await readFuseFile(backing, "/out"), bytes("keep"));
      else await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
    });
  }
}

test("dd existing-only output writes character devices without truncating them", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createDeviceFuseFileSystem(backing);
  try {
    const result = await run(["of=/dev/null", "conv=nocreat", "status=none"], bytes("XY"), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("dd supports sequential native writes without optional file information", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = new Proxy(backing, { get(target, key) {
    if (key === "fileInfo") return undefined;
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(["of=/out", "status=none"], bytes("XY"), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(backing, "/out"), bytes("XY"));
});

test("dd uses retained FUSE handles for offsets, append, truncation and existing-only output", async () => {
  for (const [args, expected] of [
    [["seek=2", "count=1", "conv=notrunc"], "abcdXYgh"],
    [["oflag=append", "conv=notrunc"], "abcdefghXY"],
    [["oflag=append"], "XY"],
    [["conv=nocreat"], "XY"],
  ] as const) {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/out", bytes("abcdefgh"));
    const result = await run(["of=/out", "bs=2", "status=none", ...args], bytes("XY"), { fs: backing });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(backing, "/out"), bytes(expected));
  }
});

test("dd retains a genuinely short positioned-device read as one partial record", async () => {
  const backing = createMemoryFuseFileSystem(), fs = createDeviceFuseFileSystem(backing);
  const read = fs.read;
  fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, 3), options);
  try {
    const result = await run(["if=/dev/zero", "bs=1M", "count=1", "status=noxfer"], undefined, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.length, 3);
    assert.match(result.stderr, /^0\+1 records in/m);
  } finally { await fs.destroy(); await backing.destroy(); }
});
