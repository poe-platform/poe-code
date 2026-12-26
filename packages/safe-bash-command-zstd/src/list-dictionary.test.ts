import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

// Native Zstandard 1.5.7: the same 16 KiB payload compressed with dictionaries
// trained from 80 samples, with explicit IDs 123456 and 654321. No dictionaries
// or decoder are needed to inspect these recorded frame headers.
const first = Buffer.from("KLUv/WdA4gEAAD9lCgATyRKWB/1RxTS86/VuvtPos93S8myD8NHnYZ4dnvGmZzw8SJ9UzEO729PSbpiPqvWbCHPR210x74a3fc5TCB+DIOjU8uiz+bbjZDSRxQmAufyubGnw3YMrJLcnZRORTVADD5wK/RzB8tsuSbwlQtWWKvqwTYJsp2yHAKM6awYx4Dhg1SQG9n8yISZO0DNcV/tRnYXrcQ3/JYKOzMpliStH810rUQ7ZcodV4K9EGJxFH5MV82EjFhn4660YJDfgJHcnIQF1ie0AxCT1A2Sk6IWxhHEnLnxWIty2YFzkcSPCWJOrBz778w1C/4QA/ZBLpFlpAYePFNF1rWOA6yWRQozeHVaMdPlV6E0yUuzPJcsUFija+nSbV02oJzJ0JVKCrGDw1EXAdUTUEe4dCX0YQZhiJj8ACdvRE1sOnToUxuEafqJ9Ybf+xE3uFv94CA4ba/4=", "base64");
const second = Buffer.from("KLUv/Wfx+wkAAD9lCgATyRKWB/1RxTS86/VuvtPos93S8myD8NHnYZ4dnvGmZzw8SJ9UzEO729PSbpiPqvWbCHPR210x74a3fc5TCB+DIOjU8uiz+bbjZDSRxQmAufyubGnw3YMrJLcnZRORTVADD5wK/RzB8tsuSbwlQtWWKvqwTYJsp2yHAKM6awYx4Dhg1SQG9n8yISZO0DNcV/tRnYXrcQ3/JYKOzMpliStH810rUQ7ZcodV4K9EGJxFH5MV82EjFhn4660YJDfgJHcnIQF1ie0AxCT1A2Sk6IWxhHEnLnxWIty2YFzkcSPCWJOrBz778w1C/4QA/ZBLpFlpAYePFNF1rWOA6yWRQozeHVaMdPlV6E0yUuzPJcsUFija+nSbV02oJzJ0JVKCrGDw1EXAdUTUEe4dCX0YQZhiJj8ACdvRE1sOnToUxuEafqJ9Ybf+xE3uFv94CA4ba/4=", "base64");
const warning = "WARNING: File contains multiple frames with different dictionary IDs. Showing dictID 0 instead";
const version = "*** Zstandard CLI (32-bit) v1.5.7, by Yann Collet ***\n";

for (const flag of ["-l", "-lv", "-lq"]) {
  for (const [name, frames, dictionary, conflicting] of [
    ["different IDs", [first, second], 0, true],
    ["reversed IDs", [second, first], 0, true],
    ["conflict followed by original ID", [first, second, first], 0, true],
    ["same ID", [first, first], 123456, false],
    ["single ID", [first], 123456, false],
  ] as const) {
    test(`zstd ${flag} lists ${name} without a dictionary`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = Buffer.concat(frames);
      await writeFuseFile(fs, "/a.zst", bytes);
      const result = await run("zstd", [flag, "a.zst"], chunks(), { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, (flag === "-lv" ? version : "") + (conflicting ? warning : ""));
      const count = frames.length;
      assert.equal(result.stdout.toString(), flag === "-lv"
        ? `a.zst \n# Zstandard Frames: ${count}\nDictID: ${dictionary}\nWindow Size: 16.0 KiB (16384 B)\n`
          + `Compressed Size: ${count === 3 ? "1.025 KiB" : `${350 * count} B`} (${350 * count} B)\n`
          + `Decompressed Size: ${(16 * count).toFixed(1)} KiB (${16384 * count} B)\nRatio: 46.8114\n`
          + `Check: XXH64${count === 1 ? " fe6b1b0e" : ""}\n\n`
        : "Frames  Skips  Compressed  Uncompressed  Ratio  Check  Filename\n"
          + `     ${count}      0 ${count === 3 ? "  1.025 KiB" : `    ${350 * count}   B`}      ${(16 * count).toFixed(1)} KiB  46.811  XXH64  a.zst\n`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.zst")), bytes);
    });
  }
}

test("zstd dictionary conflicts survive short reads and skippable frames and stay local to each file", async () => {
  const fs = createMemoryFuseFileSystem();
  const skip = Buffer.from("502a4d1803000000616263", "hex");
  const bytes = Buffer.concat([skip, first, skip, second, skip, first]);
  await writeFuseFile(fs, "/mixed.zst", bytes);
  await writeFuseFile(fs, "/single.zst", second);
  const shortReads = { ...fs,
    read(ino: Parameters<typeof fs.read>[0], fh: Parameters<typeof fs.read>[1], offset: bigint, length: number, options?: Parameters<typeof fs.read>[4]) {
      return fs.read(ino, fh, offset, Math.min(length, 3), options);
    },
  };
  const result = await run("zstd", ["-lv", "mixed.zst", "single.zst"], chunks(), { fs: shortReads });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, version + warning);
  assert.match(result.stdout.toString(), /mixed.zst \n# Zstandard Frames: 3\n# Skippable Frames: 3\nDictID: 0\n/);
  assert.match(result.stdout.toString(), /single.zst \n# Zstandard Frames: 1\nDictID: 654321\n/);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/mixed.zst")), bytes);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/single.zst")), second);
});
