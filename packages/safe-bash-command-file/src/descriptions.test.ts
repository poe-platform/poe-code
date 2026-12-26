import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { fixtures } from "./fixtures.js";
import { run } from "./helpers.js";

// Exact human descriptions from file/libmagic 5.45 for these recorded fixtures.
test("published MIME engine metadata reaches both file command execution paths", async () => {
  for (const [name, description] of [
    ["png", "PNG image data, 1 x 1, 8-bit gray+alpha, non-interlaced"],
    ["elf-header", "ELF 64-bit LSB executable, x86-64, version 1 (SYSV)"],
    ["crlf", "ASCII text, with CRLF line terminators"],
    ["ascii", "ASCII text"],
  ]) {
    const specimen = fixtures.find(fixture => fixture.name === name)!;
    const result = await run(["-b", "-"], {}, { stdin: toByteSource(specimen.bytes) });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${description}\n`);
    assert.equal(evalSyncFile(specimen.bytes, ["-b", "-"]), result.stdout);
  }
});

// Exact outputs recorded with file/libmagic 5.45.
test("truncated ELF magic and complete headers retain their descriptions and MIME types", async () => {
  const header = fixtures.find(fixture => fixture.name === "elf-header")!.bytes;
  for (const [bytes, description, mime] of [
    [header.subarray(0, 4), "ELF", "text/plain"],
    [header, "ELF 64-bit LSB executable, x86-64, version 1 (SYSV)", "application/x-executable"],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", bytes);
    for (const [args, stdout] of [
      [["/a"], `/a: ${description}\n`],
      [["-b", "--mime-type", "/a"], `${mime}\n`],
      [["-b", "-"], `${description}\n`],
      [["-b", "--mime-type", "-"], `${mime}\n`],
    ] as const) {
      const result = await run(args, {}, { fs, stdin: toByteSource(bytes) });
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
      assert.equal(evalSyncFile(bytes, args, () => bytes), stdout);
    }
  }
});

// FFmpeg 7.0.2 fixture; exact outputs recorded with file/libmagic 5.45.
test("baseline JPEG metadata reaches brief and filename-prefixed sync and async output", async () => {
  const bytes = Buffer.from("ffd8fffe000f4c61766336312e332e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004d000101000000000000000000000000000000050101010100000000000000000000000000000506100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080008001003011200021200031200ffda000c03010002110311003f0082334238000fffd9", "hex");
  const description = "JPEG image data, baseline, precision 8, 16x8, components 3";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.bin", bytes);
  for (const [args, stdout] of [
    [["-b", "/input.bin"], `${description}\n`],
    [["/input.bin"], `/input.bin: ${description}\n`],
    [["--mime-type", "/input.bin"], "/input.bin: image/jpeg\n"],
  ] as const) {
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(evalSyncFile(undefined, args, () => bytes), stdout);
  }
});
