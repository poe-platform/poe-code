import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { blockSize, UsageError } from "./format.js";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";
import { run, trace } from "./test-helpers.js";

const files: Readonly<Record<string, SyncDuVfsNode>> = {
  small: { type: "file", size: 17 },
  sample: { type: "file", size: 1025 },
  large: { type: "file", size: 16385 },
  empty: { type: "file", size: 0 },
};

// Recorded GNU du 9.10 counts; GNU 9.4 agrees. Invalid environment sizes use 1024.
for (const [value, counts] of [
  ["0x10", [2, 65, 1025, 0]], ["0X10", [2, 65, 1025, 0]],
  ["010", [3, 129, 2049, 0]], ["0010", [3, 129, 2049, 0]],
  ["0x10K", [1, 1, 2, 0]], ["010K", [1, 1, 3, 0]],
  ["08", undefined], ["09", undefined],
  ["'010", [3, 129, 2049, 0]], ["'0x10", [2, 65, 1025, 0]],
  ["10", [2, 103, 1639, 0]], ["8", [3, 129, 2049, 0]],
  ["16", [2, 65, 1025, 0]], ["1K", [1, 2, 17, 0]],
  ["+1", [17, 1025, 16385, 0]], [" 1", [17, 1025, 16385, 0]],
  ["\t1", [17, 1025, 16385, 0]], ["\n1", [17, 1025, 16385, 0]],
  ["\r\v\f+1", [17, 1025, 16385, 0]],
  ["+0x10", [2, 65, 1025, 0]], [" 010", [3, 129, 2049, 0]],
  [" +2K", [1, 1, 9, 0]], ["' +1", [17, 1025, 16385, 0]],
  ["+18446744073709551615", [1, 1, 1, 0]],
  ["+K", undefined], [" K", undefined], ["-1", undefined],
  ["+0", undefined], ["+08", undefined], ["+18446744073709551616", undefined],
  ["1 ", undefined], ["+ 1", undefined], ["\u00a01", undefined],
] as const) {
  for (const route of ["short", "long", "DU_BLOCK_SIZE", "BLOCK_SIZE", "BLOCKSIZE"] as const) {
    test(`block size ${JSON.stringify(value)} via ${route} agrees across execution paths`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const [name, node] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, new Uint8Array(node.size));
        const checked = trace(fs);
        const environment = route !== "short" && route !== "long";
        const env = { LC_ALL: "C", ...(environment ? { [route]: value } : {}) };
        const flags = route === "short" ? ["-B", value] : route === "long" ? [`--block-size=${value}`] : [];
        const args = ["--apparent-size", ...flags, ...Object.keys(files)];
        const result = await run(args, {}, { fs: checked.fs, env });
        if (!counts && !environment) {
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /block size/u);
          assert.deepEqual(checked.calls, []);
          assert.equal(evalSyncDu(args, "/", env, () => assert.fail("invalid sizes must defer before inspecting files")), undefined);
        } else {
          const expected = counts ?? [1, 2, 17, 0];
          const stdout = Object.keys(files).map((name, index) => `${expected[index]}\t${name}\n`).join("");
          assert.deepEqual(result, { exitCode: 0, stdout, stderr: "" });
          assert.equal(evalSyncDu(args, "/", env, path => files[path.slice(1)]), stdout);
          if (route === "short") {
            const attached = ["--apparent-size", `-B${value}`, ...Object.keys(files)];
            assert.deepEqual(await run(attached, {}, { fs, env }), result);
            assert.equal(evalSyncDu(attached, "/", env, path => files[path.slice(1)]), stdout);
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}

test("block-size radix parsing preserves uint64 bounds, suffixes and grouping", () => {
  for (const [value, unit] of [
    ["0xffffffffffffffff", 0xffffffffffffffffn], ["01777777777777777777777", 0xffffffffffffffffn],
    ["0XfF", 255n], ["0x1E", 30n], ["0x1B", 27n],
    ["010kB", 8000n], ["0x10KiB", 16384n],
    ["0x" + "0".repeat(1000) + "10", 16n], ["0".repeat(1000) + "10", 8n],
    ["+18446744073709551615", 0xffffffffffffffffn], [" +0xffffffffffffffff", 0xffffffffffffffffn],
  ] as const) assert.equal(blockSize(value).unit, unit, value);
  assert.deepEqual(blockSize("'010"), { unit: 8n, suffix: "", grouping: true });
  assert.deepEqual(blockSize("' +010"), { unit: 8n, suffix: "", grouping: true });
  assert.deepEqual(blockSize("KiB"), { unit: 1024n, suffix: "KiB", grouping: false });
  for (const value of ["0", "00", "0x0", "08", "09K", "0x", "0xg", "0b10", "0o10", "0x10000000000000000", "02000000000000000000000", "0xffffffffffffffffK", "0x" + "f".repeat(1000), "0" + "7".repeat(1000)]) {
    assert.throws(() => blockSize(value), UsageError, value);
  }
});

test("prefixed block sizes preserve option and environment precedence", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new Uint8Array(1025));
    for (const [flags, env, count] of [
      [[], { DU_BLOCK_SIZE: "+1", BLOCK_SIZE: " +2", BLOCKSIZE: " +4" }, "1025"],
      [[], { BLOCK_SIZE: " +2", BLOCKSIZE: " +4" }, "513"],
      [[], { BLOCKSIZE: " +4" }, "257"],
      [["-B", "+0x10"], { DU_BLOCK_SIZE: "+1", BLOCK_SIZE: " +2" }, "65"],
      [["--block-size= +010"], { DU_BLOCK_SIZE: "bad" }, "129"],
      [[], { DU_BLOCK_SIZE: "+K", BLOCK_SIZE: "+1" }, "2"],
      [[], { DU_BLOCK_SIZE: "+18446744073709551616", BLOCK_SIZE: "+1", POSIXLY_CORRECT: "" }, "3"],
    ] as const) {
      const args = ["--apparent-size", ...flags, "/file"];
      const stdout = `${count}\t/file\n`;
      assert.deepEqual(await run(args, {}, { fs, env }), { exitCode: 0, stdout, stderr: "" });
      assert.equal(evalSyncDu(args, "/", env, () => ({ type: "file", size: 1025 })), stdout);
    }
  } finally { await fs.destroy(); }
});
