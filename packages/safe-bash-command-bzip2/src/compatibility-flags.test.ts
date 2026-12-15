import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { chunks, run } from "./helpers.js";

const input = Buffer.from("hello world\n".repeat(20));

test("information flags print the codec version and license to stderr without opening operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  for (const command of ["bzip2", "bunzip2", "bzcat"]) {
    for (const flag of ["--version", "-V", "--license", "-L"]) {
      const result = await run(command, [flag, "input", "--invalid"], {
        [Symbol.asyncIterator]() { assert.fail("information flags must not read stdin"); },
      }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.length, 0);
      assert.ok(result.stderr.includes("Version 1.1.0-libbz2-rs-sys-0.2.7"));
      assert.ok(result.stderr.includes("WITHOUT ANY WARRANTY"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
      await assert.rejects(readFuseFile(fs, "/input.bz2"));
    }
  }
});

test("obsolete repetitive flags warn but preserve compression and decompression", async () => {
  const baseline = await run("bzip2", ["-c"], chunks(input));
  for (const flag of ["--repetitive-fast", "--repetitive-best"]) {
    const result = await run("bzip2", [flag, "-qc"], chunks(input));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, baseline.stdout);
    assert.equal(result.stderr, `bzip2: ${flag} is redundant in versions 0.9.5 and above\n`);
  }
  const decoded = await run("bunzip2", ["-c"], chunks(baseline.stdout), { env: { BZIP2: "--repetitive-best" } });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, input);
  assert.equal(decoded.stderr, "bunzip2: --repetitive-best is redundant in versions 0.9.5 and above\n");
});

// Recorded with bzip2 1.0.8 using the input above; no native process runs in tests.
const blockDetails = "\n    block 1: crc = 0xdb774737, combined CRC = 0xdb774737, size = 240\n    final combined CRC = 0xdb774737\n";
const summary = "3.871:1,  2.067 bits/byte, 74.17% saved, 240 in, 62 out.\n";

test("repeated verbosity emits real block, coding and sorting details", async () => {
  const baseline = await run("bzip2", ["-c"], chunks(input));
  for (const level of [2, 3, 4, 5]) {
    const result = await run("bzip2", [`-${"v".repeat(level)}c`], chunks(input.subarray(0, 37), input.subarray(37)));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, baseline.stdout);
    if (level === 2) assert.equal(result.stderr, `  (stdin): ${blockDetails}    ${summary}`);
    if (level >= 3) assert.ok(result.stderr.includes("after MTF & 1-2 coding"), result.stderr);
    if (level >= 4) assert.ok(result.stderr.includes("bucket sorting"), result.stderr);
  }
  const decoded = await run("bzcat", ["-vv"], chunks(baseline.stdout));
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.deepEqual(decoded.stdout, input);
  assert.equal(decoded.stderr, "  (stdin): \n    [1: huff+mtf rt+rld]\n    done\n");
});
