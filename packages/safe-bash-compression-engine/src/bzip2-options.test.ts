import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";
import { evalSyncCompression } from "./sync.js";

test("bzip2 information and compatibility flags are scoped to its aliases", () => {
  for (const command of ["bzip2", "bunzip2", "bzcat"]) {
    for (const flag of ["--version", "-V", "--license", "-L"]) {
      assert.equal(parseOptions(command, [flag, "--invalid"]).bzip2License, true);
    }
    assert.deepEqual(parseOptions(command, ["--repetitive-fast", "--repetitive-best"]).bzip2Warnings, [
      "--repetitive-fast is redundant in versions 0.9.5 and above",
      "--repetitive-best is redundant in versions 0.9.5 and above",
    ]);
  }
  for (const flag of ["--version", "-V", "--license", "-L", "--repetitive-fast", "--repetitive-best"]) {
    assert.throws(() => parseOptions("gzip", [flag]));
  }
});

test("bzip2 verbosity counts repeated flags and caps at four", () => {
  assert.equal(parseOptions("bzip2", ["-v"]).bzip2Verbose, 1);
  assert.equal(parseOptions("bzip2", ["-vv", "--verbose"]).bzip2Verbose, 3);
  assert.equal(parseOptions("bzip2", ["-vvvvvv"]).bzip2Verbose, 4);
});

test("synchronous compression defers flags that require stderr to the command", () => {
  for (const flag of ["-V", "-v", "-vv", "--repetitive-fast"]) {
    assert.equal(evalSyncCompression("bzip2", new Uint8Array(), [flag, "-c"]), undefined);
  }
  assert.ok(evalSyncCompression("bzip2", new Uint8Array(), ["-c"]));
});
