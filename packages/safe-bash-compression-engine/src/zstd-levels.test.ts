import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";
import { createCodec } from "./codec-loader.js";
import zstd from "./native/generated/zstd.mjs";

// Zstandard v1.5.7 CLI contract: ordinary levels through 19, --ultra through
// 22, and --fast[=N] selects negative levels, capped at ZSTD_minCLevel().
const cases: [string[], number][] = [
  [[], 3], [["-9"], 9], [["-10"], 10], [["-19"], 19],
  [["--ultra", "-20"], 20], [["-21", "--ultra"], 21], [["--ultra", "-22"], 22],
  [["--fast"], -1], [["--fast=5"], -5], [["--fast=131072"], -131072],
  [["--fast=131073"], -131072], [["--fast=5", "-10"], 10], [["-19", "--fast"], -1],
];
for (const [args, level] of cases) {
  test(`Zstandard ${args.join(" ") || "default"} selects level ${level}`, () => {
    assert.equal(parseOptions("zstd", args).level, level);
  });
}

test("Zstandard rejects malformed acceleration before processing operands", () => {
  for (const argument of ["--fast=", "--fast=0", "--fast=-1", "--fast=1.5", "--fast=bad", "--fast=4294967296"]) {
    assert.throws(() => parseOptions("zstd", [argument, "input"]));
  }
});

for (const level of [9, 10, 19, 20, 21, 22, -1, -5, -131072]) {
  test(`Zstandard codec passes level ${level} to native compression and round trips`, async () => {
    const input = new TextEncoder().encode("zstd compression level contract\n".repeat(20));
    let requested: number | undefined;
    const codec = await createCodec({ format: "zstd", decompress: false, level }, new AbortController().signal, wasi => {
      const module = zstd(wasi);
      const create = module.bridge_create;
      module.bridge_create = (...args) => { requested = args[1]; return create(...args); };
      return module;
    });
    const output = new Uint8Array(65536);
    let encoded: Uint8Array;
    try {
      const result = codec.step(input, output, true);
      assert.equal(requested, level);
      assert.equal(result.status, "end");
      assert.equal(result.consumed, input.length);
      encoded = output.slice(0, result.produced);
      assert.deepEqual([...encoded.subarray(0, 4)], [0x28, 0xb5, 0x2f, 0xfd]);
    } finally { codec.close(); }
    const decoder = await createCodec({ format: "zstd", decompress: true, level: 3 }, new AbortController().signal);
    try {
      const result = decoder.step(encoded, output, true);
      assert.equal(result.status, "end");
      assert.deepEqual(output.subarray(0, result.produced), input);
    } finally { decoder.close(); }
  });
}

test("codec level validation preserves other formats and rejects unrepresentable Zstandard levels", async () => {
  for (const [format, level] of [["zstd", -131073], ["zstd", 23], ["zstd", NaN], ["zstd", 1.5], ["xz", 10], ["bzip2", 0]] as const) {
    await assert.rejects(createCodec({ format, level, decompress: false }, new AbortController().signal), RangeError);
  }
});

test("native Zstandard high and fast levels retain explicit allocation quotas", () => {
  for (const level of [22, -5]) {
    const module = zstd({ fd_prestat_get: () => 8 });
    module._initialize?.();
    try {
      assert.equal(module.bridge_create(0, level, 1024, 30, 0), -2);
      assert.ok(module.bridge_peak() <= 1024);
    } finally { module.bridge_destroy(); }
    assert.equal(module.bridge_used(), 0);
  }
});

test("Zstandard caps levels at the CLI maximum selected by --ultra", () => {
  for (const [args, level] of [[["-20"], 19], [["-22", "--ultra"], 22], [["--ultra", "-23"], 22]] as [string[], number][]) {
    const options = parseOptions("zstd", args);
    assert.equal(options.level, level);
    assert.equal(options.zstdLevelWarning, args.includes("-22") ? undefined : `Warning : compression level higher than max, reduced to ${level} \n`);
  }
  assert.equal(parseOptions("zstd", ["-0"]).level, 3);
});
