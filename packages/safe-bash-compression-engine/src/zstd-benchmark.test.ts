import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";

test("Zstandard 1.5.7 benchmark controls parse without changing ordinary compression", () => {
  const options = parseOptions("zstd", ["-b3e4i0", "-B1KiB", "-S", "input"]);
  assert.deepEqual(options.zstdBenchmark, { end: 4, seconds: 0, blockSize: 1024, separate: true });
  assert.equal(options.level, 3);
  assert.deepEqual(options.operands, ["input"]);
  assert.equal(parseOptions("zstd", ["-3c", "input"]).zstdBenchmark, undefined);
  assert.deepEqual(parseOptions("zstd", ["-b"]).operands, []);
});

test("benchmark validation retains sandbox boundaries", () => {
  for (const args of [["-b3", "-B0"], ["-b3", "-i999999999999999"], ["-b3", "--priority=rt"], ["-b3", "--train"]]) {
    assert.throws(() => parseOptions("zstd", args));
  }
});

test("benchmark controls alone do not change the compression operation", () => {
  assert.equal(parseOptions("zstd", ["-i0", "-e4", "input"]).zstdBenchmark, undefined);
});
