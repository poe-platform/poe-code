import assert from "node:assert/strict";
import { test } from "node:test";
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
