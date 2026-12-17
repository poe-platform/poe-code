import assert from "node:assert/strict";
import { test } from "node:test";
import { createOptionsParser, formats } from "./options.js";
import { boundedCodec } from "./bounded-codec.js";
import { CodecReader } from "./codec.js";

const parse = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);
const plain = Buffer.from("threadless xz\n");
// Recorded with XZ Utils 5.8.3, built with XZ_THREADS=no, -0c -T2.
const encoded = Buffer.from("fd377a585a000004e6d6b446020021010c0000008f98419c01000d7468726561646c65737320787a0a000000828d177509573bee0001260e081be0041fb6f37d010000000004595a", "hex");

async function transform(args: string[], bytes: Uint8Array) {
  const signal = new AbortController().signal;
  const reader = new CodecReader((async function* () { yield bytes; })(), signal);
  const output: Uint8Array[] = [];
  for await (const chunk of boundedCodec(reader, { ...parse("xz", args), format: "xz" }, signal)) output.push(chunk);
  return Buffer.concat(output);
}

test("XZ thread selection matches the upstream threadless codec", async () => {
  for (const flag of ["-T0", "-T1", "-T2", "-T+1", "--threads=16384"]) {
    assert.deepEqual(await transform(["-0c", flag, "-M16MiB"], plain), encoded);
  }
  assert.deepEqual(await transform(["-d", "-T2", "--memlimit-mt-decompress=1"], encoded), plain);
  await assert.rejects(transform(["-d", "-T2", "--memlimit-mt-decompress=1", "-M1KiB"], encoded), /memory limit/);
  await assert.rejects(transform(["-0c", "-T2", "-M1KiB", "--no-adjust"], plain), /memory limit/);
});
