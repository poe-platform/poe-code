import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { parseOptions } from "./options.js";
import { evalSyncCompression } from "./sync.js";
import { transform } from "./stream.js";

test("gzip verbosity is retained for each alias and the last quiet/verbose flag wins", () => {
  for (const name of ["gzip", "gunzip", "zcat"]) {
    for (const flags of [["-v"], ["--verbose"], ["-qvv"], ["--quiet", "--verbose"]]) {
      const options = parseOptions(name, flags);
      assert.equal(options.gzipVerbose, true);
      assert.equal(options.quiet, 0);
    }
    const options = parseOptions(name, ["-vq"]);
    assert.equal(options.gzipVerbose, false);
    assert.equal(options.quiet, 1);
  }
  assert.equal(parseOptions("bzip2", ["-qvv"]).bzip2Verbose, 2);
  assert.equal(parseOptions("bzip2", ["-qvv"]).quiet, 1);
});

test("gzip sync execution defers verbose and list output to the command", () => {
  for (const flag of ["-v", "--verbose", "-l", "-lv"]) {
    assert.equal(evalSyncCompression("gzip", new Uint8Array(), [flag, "-c"]), undefined);
  }
  assert.ok(evalSyncCompression("gzip", new Uint8Array(), ["-vqc"]));
});

test("gzip stream statistics exclude optional header bytes from the compression ratio", async () => {
  const named = Buffer.from("1f8b080800000000000366696c6500cb48cdc9c9e7020020303a3606000000", "hex");
  for (const decompress of [false, true]) {
    const options = parseOptions("gzip", decompress ? ["-dv"] : ["-v"]);
    const statistics = { inputBytes: 0, outputBytes: 0, gzipOverhead: 0 };
    await transform(toByteSource(decompress ? named : "hello\n"), async bytes => {
      for await (const chunk of bytes) assert.ok(chunk.length);
    }, { ...options, gzipHeader: { name: "file", mtime: 0 }, statistics }, new AbortController().signal);
    assert.equal(statistics.gzipOverhead, 23);
    assert.equal(decompress ? statistics.inputBytes : statistics.outputBytes, 31);
    assert.equal(decompress ? statistics.outputBytes : statistics.inputBytes, 6);
  }
});
