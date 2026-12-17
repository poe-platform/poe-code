import assert from "node:assert/strict";
import test from "node:test";
import { createOptionsParser, formats } from "./options.js";

const parse = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);

test("XZ reads defaults, then invocation environment, then command line", () => {
  const env = { XZ_DEFAULTS: " -1\t--check=crc32 ignored \n", XZ_OPT: "-3 --keep" };
  assert.equal(parse("xz", [], env).level, 3);
  const options = parse("xz", ["-0c", "input"], env);
  assert.equal(options.level, 0);
  assert.equal(options.xzCheck, 1);
  assert.equal(options.keep, true);
  assert.deepEqual(options.operands, ["input"]);
  assert.equal(parse("xz", ["-c"], { XZ_DEFAULTS: "-- --invalid", XZ_OPT: "-2" }).level, 2);
  assert.throws(() => parse("xz", [], { XZ_OPT: "--unknown" }), /unrecognized/);
  assert.throws(() => parse("xz", ["1"], { XZ_OPT: "--threads" }));
});

test("XZ information requests and filename lists retain option boundaries", () => {
  assert.equal(parse("xz", ["--robot", "--version"]).xzMessage, "version");
  assert.equal(parse("xz", ["-H"]).xzMessage, "long-help");
  assert.equal(parse("xz", ["--filters-help"]).xzMessage, "filters-help");
  assert.equal(parse("xz", ["--robot", "--memlimit=16MiB", "--info-memory"]).xzCompressMemory, 16 * 1024 ** 2);
  assert.deepEqual(parse("xz", ["--files0=list", "file"]).xzFiles, { name: "list", delimiter: "\0" });
  assert.deepEqual(parse("xz", ["--files"]).operands, []);
  assert.deepEqual(parse("xz", ["--files", "file"]).operands, ["file"]);
  assert.deepEqual(parse("xz", ["--", "--files"]).operands, ["--files"]);
  assert.throws(() => parse("xz", ["--files", "--files0=list"]), /Only one/);
  assert.equal(parse("xz", ["-vvq"]).xzVerbose, 1);
  assert.equal(parse("xz", ["-qv"]).quiet, 0);
});

test("legacy alias format is a default that environment options can override", () => {
  const legacy = createOptionsParser([{ ...formats.xz, format: "xz", names: ["lzma", "unlzma", "lzcat"] }]);
  assert.equal(legacy("lzma", []).xzFormat, "lzma");
  assert.equal(legacy("lzma", [], { XZ_OPT: "--format=xz" }).xzFormat, "xz");
  assert.equal(legacy("lzma", ["--format=raw"], { XZ_OPT: "--format=xz" }).xzFormat, "raw");
});
