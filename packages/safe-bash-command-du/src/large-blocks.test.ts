import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu } from "./index.js";
import { metadata, run, trace } from "./test-helpers.js";

// Recorded with GNU coreutils du 9.4, apparent size 12345 bytes.
for (const [size, output] of [
  ["P", "1P"], ["E", "1E"], ["EB", "1EB"], ["EiB", "1EiB"],
  ["9007199254740993", "1"], ["18446744073709551615", "1"],
] as const) test(`du accepts exact block size ${size}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array(12345));
  const args = ["--apparent-size", `-B${size}`, "file"];
  const stdout = `${output}\tfile\n`;
  assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" });
  assert.equal(evalSyncDu(args, "/", {}, () => ({ type: "file", size: 12345 })), stdout);
});

test("du rejects zero and uint64 overflow before inspecting files", async () => {
  const checked = trace(createMemoryFuseFileSystem());
  for (const size of ["0", "0E", "18446744073709551616", "16E", "Z", "9".repeat(1000)]) {
    const result = await run(["--apparent-size", `-B${size}`, "file"], {}, { fs: checked.fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("block size"));
  }
  assert.deepEqual(checked.calls, []);
});

test("large thresholds retain the exact boundary and sign", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/file", new Uint8Array());
  const fs = metadata(base, stat => ({ ...stat, size: 9007199254740992n }));
  for (const [threshold, stdout] of [
    ["9007199254740992", "9007199254740992\tfile\n"],
    ["9007199254740993", ""],
    ["-9007199254740991", ""],
    ["-9007199254740992", "9007199254740992\tfile\n"],
    ["E", ""],
  ] as const) {
    assert.deepEqual(await run(["-b", `-t${threshold}`, "file"], {}, { fs }), { exitCode: 0, stdout, stderr: "" });
  }
  assert.deepEqual(await run(["--apparent-size", "file"], {}, { fs, env: { DU_BLOCK_SIZE: "E" } }),
    { exitCode: 0, stdout: "1E\tfile\n", stderr: "" });
});
