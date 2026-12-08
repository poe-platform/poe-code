import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";

for (const [operation, flags] of [
  ["write", []], ["write", ["conv=excl"]], ["write", ["conv=nocreat"]],
  ["append", ["oflag=append"]],
] as const) {
  for (const existing of [false, true]) {
    test(`dd refuses unavailable ${operation} before output mutation (${flags.join(",")}, existing=${existing})`, async () => {
      const backing = createMemoryFileSystem();
      if (existing) await backing.writeFile("/out", bytes("keep"));
      const fs = new Proxy(backing.fuse!, { get(target, key) {
        if (key === operation) return undefined;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const result = await run(["of=/out", "status=none", ...flags], bytes("XY"), { fs });
      assert.notEqual(result.exitCode, 0);
      if (existing) assert.deepEqual(await backing.readFile("/out"), bytes("keep"));
      else await assert.rejects(backing.stat("/out"), { code: "ENOENT" });
    });
  }
}

test("dd existing-only output writes character devices without truncating them", async () => {
  const backing = createMemoryFileSystem();
  const fs = createDeviceFuseFileSystem(backing.fuse!);
  try {
    const result = await run(["of=/dev/null", "conv=nocreat", "status=none"], bytes("XY"), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
  } finally { await fs.destroy(); await backing.fuse!.destroy(); }
});

test("dd supports sequential native writes without optional file information", async () => {
  const backing = createMemoryFileSystem();
  const fs = new Proxy(backing.fuse!, { get(target, key) {
    if (key === "fileInfo") return undefined;
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(["of=/out", "status=none"], bytes("XY"), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await backing.readFile("/out"), bytes("XY"));
});

test("dd uses retained FUSE handles for offsets, append, truncation and existing-only output", async () => {
  for (const [args, expected] of [
    [["seek=2", "count=1", "conv=notrunc"], "abcdXYgh"],
    [["oflag=append", "conv=notrunc"], "abcdefghXY"],
    [["oflag=append"], "XY"],
    [["conv=nocreat"], "XY"],
  ] as const) {
    const backing = createMemoryFileSystem();
    await backing.writeFile("/out", bytes("abcdefgh"));
    const result = await run(["of=/out", "bs=2", "status=none", ...args], bytes("XY"), { fs: backing.fuse! });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await backing.readFile("/out"), bytes(expected));
  }
});
