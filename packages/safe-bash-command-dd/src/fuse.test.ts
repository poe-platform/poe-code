import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { bytes, run } from "./helpers.js";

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
