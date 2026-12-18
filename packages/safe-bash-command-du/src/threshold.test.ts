import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";
import { thresholdSize, UsageError } from "./format.js";
import { run, seed, trace } from "./test-helpers.js";

// GNU du uses base-zero integers for thresholds (coreutils v9.7, du.c).
for (const [value, stdout] of [
  ["8", "8\teight\n16\tsixteen\n"],
  ["010", "8\teight\n16\tsixteen\n"],
  ["0x10", "16\tsixteen\n"],
  ["+010", "8\teight\n16\tsixteen\n"],
  ["+0X10", "16\tsixteen\n"],
  ["-8", "8\teight\n"],
  ["-010", "8\teight\n"],
  ["-0x10", "8\teight\n16\tsixteen\n"],
  ["0x9", "16\tsixteen\n"],
] as const) test(`base-zero threshold ${value} agrees across execution paths`, async () => {
  const fs = createMemoryFuseFileSystem();
  const nodes: Readonly<Record<string, SyncDuVfsNode>> = {
    "/eight": { type: "file", size: 8 },
    "/sixteen": { type: "file", size: 16 },
  };
  try {
    await writeFuseFile(fs, "/eight", new Uint8Array(8));
    await writeFuseFile(fs, "/sixteen", new Uint8Array(16));
    for (const flags of [[`--threshold=${value}`], ["-t", value], [`-t${value}`]]) {
      const args = ["-b", ...flags, "eight", "sixteen"];
      assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" });
      assert.equal(evalSyncDu(args, "/", {}, path => nodes[path]), stdout);
    }
  } finally { await fs.destroy(); }
});

test("octal threshold includes the eight-byte directory total", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await seed(fs);
    assert.deepEqual(await run(["-b", "-t010", "tree"], {}, { fs }), {
      exitCode: 0, stdout: "8\ttree\n", stderr: "",
    });
  } finally { await fs.destroy(); }
});

test("invalid base-zero thresholds fail before filesystem access and defer sync execution", async () => {
  const fs = createMemoryFuseFileSystem();
  const checked = trace(fs);
  try {
    for (const value of ["09", "+09", "-09", "0x", "0xg", "0b10", "--010", "+-0x10", "-00", "-0x0", "0x10000000000000000", "02000000000000000000000", "0x" + "f".repeat(1000)]) {
      for (const flags of [[`--threshold=${value}`], ["-t", value]]) {
        const args = ["-b", ...flags, "file"];
        const result = await run(args, {}, { fs: checked.fs });
        assert.equal(result.exitCode, 1, value);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("threshold") || result.stderr.includes("block size"));
        assert.equal(evalSyncDu(args, "/", {}, () => assert.fail("must defer before inspecting files")), undefined);
      }
    }
    assert.deepEqual(checked.calls, []);
  } finally { await fs.destroy(); }
});

test("base-zero thresholds retain argument-byte and work budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  const checked = trace(fs);
  try {
    for (const limits of [{ maxArgumentBytes: 20 }, { maxSteps: 20 }]) {
      const result = await run(["-b", "-t0x" + "0".repeat(1000) + "10", "file"], { limits }, { fs: checked.fs });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /limit exceeded/u);
    }
    assert.deepEqual(checked.calls, []);
  } finally { await fs.destroy(); }
});

test("threshold parser retains exact uint64 bounds, suffixes and signed base-zero values", () => {
  for (const [value, expected] of [
    ["0", 0n], ["0Q", 0n], ["+00", 0n], ["0x0", 0n], ["010", 8n], ["-010", -8n],
    ["0XfF", 255n], ["-0x10", -16n], ["010K", 8192n], ["0x10kB", 16000n],
    ["K", 1024n], ["-KiB", -1024n], ["+1M", 1048576n],
    ["9007199254740991", 9007199254740991n], ["9007199254740992", 9007199254740992n],
    ["18446744073709551615", 0xffffffffffffffffn],
    ["0xffffffffffffffff", 0xffffffffffffffffn],
    ["01777777777777777777777", 0xffffffffffffffffn],
    ["0x" + "0".repeat(1000) + "10", 16n],
  ] as const) assert.equal(thresholdSize(value), expected, value);
  for (const value of ["", "+", "09", "08K", "0x", "0xg", "-0", "-0x0K", "si", "human-readable", "18446744073709551616", "0xffffffffffffffffK", "02000000000000000000000", "9".repeat(1000)]) {
    assert.throws(() => thresholdSize(value), UsageError, value);
  }
});
