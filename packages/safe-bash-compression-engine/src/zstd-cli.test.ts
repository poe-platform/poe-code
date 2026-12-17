import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";

test("Zstandard verbosity, version and extended help are parsed", () => {
  assert.equal(parseOptions("zstd", ["-v"]).zstdVerbose, 1);
  assert.equal(parseOptions("zstd", ["-qv"]).zstdVerbose, 0);
  assert.equal(parseOptions("zstd", ["-vq"]).zstdVerbose, 0);
  for (const flag of ["-V", "--version"]) assert.equal(parseOptions("zstd", [flag]).zstdVersion, true);
  assert.equal(parseOptions("zstd", ["-H"]).help, true);
});

test("Zstandard environment defaults yield to command line controls", () => {
  assert.equal(parseOptions("zstd", [], { ZSTD_CLEVEL: "9" }).level, 9);
  assert.equal(parseOptions("zstd", [], { ZSTD_CLEVEL: "-5" }).level, -5);
  assert.equal(parseOptions("zstd", [], { ZSTD_CLEVEL: "+5" }).level, 5);
  assert.equal(parseOptions("zstd", ["-2"], { ZSTD_CLEVEL: "9" }).level, 2);
  assert.equal(parseOptions("zstd", [], { ZSTD_CLEVEL: "0" }).level, 3);
  assert.equal(parseOptions("zstd", [], { ZSTD_CLEVEL: "bad" }).level, 3);
  assert.deepEqual(parseOptions("zstd", [], { ZSTD_CLEVEL: "bad" }).zstdWarnings,
    ["Ignore environment variable setting ZSTD_CLEVEL=bad: not a valid integer value \n"]);
  assert.throws(() => parseOptions("zstd", [], { ZSTD_NBTHREADS: "2" }), /single-threaded/);
  assert.doesNotThrow(() => parseOptions("zstd", ["-T1"], { ZSTD_NBTHREADS: "2" }));
  assert.doesNotThrow(() => parseOptions("zstd", ["--single-thread"], { ZSTD_NBTHREADS: "2" }));
});

test("synchronous zstd defers diagnostics and help to the command", async () => {
  const { evalSyncCompression } = await import("./sync.js");
  for (const flag of ["-v", "--verbose", "-V", "--version", "-H", "--help"]) {
    assert.equal(evalSyncCompression("zstd", new Uint8Array(), [flag, "-c"]), undefined, flag);
  }
});
