import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";
import { transform } from "./stream.js";

const input = Buffer.from("hello world\n".repeat(20));

test("codec diagnostics are awaited before publishing compressed bytes", async () => {
  let diagnostics = "";
  const chunks: Uint8Array[] = [];
  const options = parseOptions("bzip2", ["-vvc"]);
  options.onBzip2Diagnostic = async text => {
    await Promise.resolve();
    diagnostics += text;
  };
  await transform((async function* () { yield input; })(), async output => {
    for await (const bytes of output) {
      assert.ok(diagnostics.includes("final combined CRC = 0xdb774737"));
      chunks.push(bytes);
    }
  }, options, new AbortController().signal);
  assert.equal(diagnostics, "    block 1: crc = 0xdb774737, combined CRC = 0xdb774737, size = 240\n    final combined CRC = 0xdb774737\n   ");
  assert.equal(Buffer.concat(chunks).length, 62);
});

test("diagnostic sink failures stop output and do not leak into the next codec", async () => {
  const failure = new Error("stderr closed");
  const options = parseOptions("bzip2", ["-vvvvc"]);
  options.onBzip2Diagnostic = async () => { throw failure; };
  await assert.rejects(transform((async function* () { yield input; })(), async output => {
    for await (const ignoredBytes of output) assert.fail("failed diagnostic write must stop output");
  }, options, new AbortController().signal), error => error === failure);
  let outputBytes = 0;
  await transform((async function* () { yield input; })(), async output => {
    for await (const bytes of output) outputBytes += bytes.length;
  }, { ...parseOptions("bzip2", ["-c"]), onBzip2Diagnostic() { assert.fail("quiet codec emitted diagnostics"); } }, new AbortController().signal);
  assert.equal(outputBytes, 62);
});
