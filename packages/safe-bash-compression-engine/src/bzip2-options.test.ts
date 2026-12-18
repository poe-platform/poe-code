import assert from "node:assert/strict";
import test from "node:test";
import { createOptionsParser, formats, parseOptions, profiles } from "./options.js";
import { evalSyncCompression } from "./sync.js";

test("bzip2 scans short selectors before long selectors, preserving order within each pass", () => {
  // bzip2 1.0.8 bzip2.c scans short options first, then long options.
  for (const [args, expected] of [
    [["--compress", "-d"], { decompress: false, level: 9 }],
    [["--decompress", "-z"], { decompress: true, level: 9 }],
    [["--fast", "-9"], { decompress: false, level: 1 }],
    [["--best", "-1"], { decompress: false, level: 9 }],
    [["-dz19"], { decompress: false, level: 9 }],
    [["-zd91"], { decompress: true, level: 1 }],
    [["--decompress", "--compress", "--fast", "--best"], { decompress: false, level: 9 }],
    [["--compress", "--decompress", "--best", "--fast"], { decompress: true, level: 1 }],
  ] as const) {
    const actual = parseOptions("bzip2", args);
    assert.deepEqual({ decompress: actual.decompress, level: actual.level }, expected, args.join(" "));
  }
});

test("bzip2 respects the option terminator in both passes and collects operands once", () => {
  const actual = parseOptions("bzip2", ["first", "--fast", "-9", "-", "--", "--best", "-d", "last"]);
  assert.equal(actual.level, 1);
  assert.equal(actual.decompress, false);
  assert.deepEqual(actual.operands, ["first", "-", "--best", "-d", "last"]);
});

test("other compression formats preserve mixed option order", () => {
  const parse = createOptionsParser([...profiles, { ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);
  for (const command of ["gzip", "xz", "zstd"]) {
    assert.equal(parse(command, ["--fast", "-9"]).level, 9);
    assert.equal(parse(command, ["--best", "-1"]).level, 1);
  }
});

test("bzip2 mixed selectors choose the codec mode and block size for a tiny roundtrip", () => {
  const input = new TextEncoder().encode("mixed selectors\n");
  const encoded = evalSyncCompression("bzip2", input, ["--compress", "-d", "--fast", "-9c"]);
  assert.ok(encoded);
  assert.equal(new TextDecoder().decode(encoded.subarray(0, 4)), "BZh1");
  assert.deepEqual(evalSyncCompression("bzip2", encoded, ["--decompress", "-zc"]), input);
});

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
