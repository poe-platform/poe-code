import assert from "node:assert/strict";
import test from "node:test";
import { createOptionsParser, formats, parseOptions } from "./options.js";

test("Zstandard accepts automatic and single thread selection", () => {
  for (const args of [["-T0"], ["-T", "0"], ["--threads=0"], ["--threads", "0"], ["-T1"]]) assert.doesNotThrow(() => parseOptions("zstd", args));
  assert.throws(() => parseOptions("zstd", ["-T2"]));
});

test("xz, zstd, and bzip2 accept -z and --compress while gzip rejects -z", () => {
  const parseXz = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);
  for (const args of [["-z", "-k", "bundle.tar"], ["--compress", "-k", "bundle.tar"], ["-d", "-z", "bundle.tar"]]) {
    const xzOpts = parseXz("xz", args);
    assert.equal(xzOpts.decompress, false);
    assert.equal(xzOpts.test, false);
    const zstdOpts = parseOptions("zstd", args);
    assert.equal(zstdOpts.decompress, false);
    const bzip2Opts = parseOptions("bzip2", args);
    assert.equal(bzip2Opts.decompress, false);
  }
  assert.throws(() => parseOptions("gzip", ["-z"]));
});

const parseXz = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);

test("threadless XZ accepts the upstream thread-count range", () => {
  for (const value of ["0", "1", "2", "16384", "+1", "+2", "0002", "max", "1KiB"]) {
    for (const args of [[`-T${value}`], ["-T", value], [`--threads=${value}`], ["--threads", value]]) {
      assert.doesNotThrow(() => parseXz("xz", args), args.join(" "));
    }
  }
  for (const value of ["", "+", "-1", "16385", "1.5", "NaN", "Infinity", "2x"]) {
    assert.throws(() => parseXz("xz", [`--threads=${value}`]), value);
    assert.throws(() => parseXz("xz", ["-T", value]), value);
  }
  assert.throws(() => parseXz("xz", ["-T"]));
});

test("XZ short memory limits share long-form validation and ordered overrides", () => {
  for (const args of [["-M16MiB"], ["-M", "16MiB"]]) {
    assert.deepEqual(parseXz("xz", args), parseXz("xz", ["--memlimit=16MiB"]));
  }
  const options = parseXz("xz", ["-M16MiB", "--memlimit-decompress=1MiB"]);
  assert.equal(options.xzCompressMemory, 16 * 1024 ** 2);
  assert.equal(options.xzDecompressMemory, 1024 ** 2);
  assert.equal(parseXz("xz", ["--memlimit-compress=1", "-M0"]).xzCompressMemory, 0);
  for (const value of ["", "-1", "50%", "1B", "1.5MiB", "999999999999999999999999"]) {
    assert.throws(() => parseXz("xz", ["-M", value]), value);
  }
  assert.equal(parseOptions("zstd", ["-M16MiB"]).zstd!.memory, 16 * 1024 ** 2);
});
