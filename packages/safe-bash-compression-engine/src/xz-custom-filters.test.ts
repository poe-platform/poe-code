import assert from "node:assert/strict";
import { test } from "node:test";
import { createOptionsParser, formats } from "./options.js";
import { boundedCodec } from "./bounded-codec.js";
import { CodecReader } from "./codec.js";
import cases from "./xz-custom-filters-cases.json" with { type: "json" };

const parse = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);
const plain = Buffer.from("hello world");
async function transform(args: string[], bytes = plain) {
  const options = parse("xz", args);
  const signal = new AbortController().signal;
  const reader = new CodecReader((async function* () {
    for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
  })(), signal);
  const output: Uint8Array[] = [];
  for await (const part of boundedCodec(reader, { ...options, format: "xz" }, signal)) output.push(part);
  return Buffer.concat(output);
}

// Recorded with XZ Utils 5.8.3, single-threaded. Each BCJ input contains real
// branch instructions; every raw result differs from unfiltered LZMA2.
test("XZ architecture filters and selected Blocks match recorded reference bytes", async () => {
  for (const { args, instruction, count, output } of cases) {
    const bytes = Buffer.from(instruction.repeat(count), "hex");
    const encoded = await transform(args, bytes);
    assert.equal(encoded.toString("hex"), output, args.join(" "));
    assert.deepEqual(await transform(["-d", ...args], encoded), bytes);
  }
});

test("XZ filter strings replace previous chains and accept presets", async () => {
  const expected = await transform(["--delta", "--lzma2=dict=1MiB"]);
  assert.deepEqual(await transform(["--arm", "--filters=delta lzma2:dict=1MiB"]), expected);
  assert.deepEqual(await transform(["--filters", "--delta --lzma2=dict=1MiB"]), expected);
  assert.deepEqual(await transform(["--filters=3e"]), await transform(["-3e"]));
  assert.deepEqual(await transform(["--filters=delta lzma2", "-3"]), await transform(["-3"]));
  assert.deepEqual(await transform(["--filters=arm lzma2", "--delta", "--lzma2=dict=1MiB"]), expected);
});

test("XZ block lists select named filter chains and repeat omitted entries", async () => {
  const args = ["--filters=lzma2:dict=1MiB", "--filters1=delta lzma2:dict=1MiB", "--filters9=x86 lzma2:dict=1MiB", "--block-list=1:4,,9:0"];
  const encoded = await transform(args);
  assert.deepEqual(await transform(["-d"], encoded), plain);
  assert.deepEqual(await transform([...args, "--block-list=1:4,1:4,9:0"]), encoded);
});

test("XZ applies memory adjustment to every selected chain before switching", async () => {
  const args = ["--filters=lzma2:dict=1MiB", "--block-list=4,1:4,0:0"];
  const expected = await transform([...args, "--filters1=delta lzma2:dict=1MiB"]);
  const adjusted = await transform([...args, "--filters1=delta lzma2:dict=64MiB", "--memlimit=16MiB"]);
  assert.deepEqual(adjusted, expected);
  assert.deepEqual(await transform(["-d"], adjusted), plain);
});

test("XZ rejects malformed block selectors and bounds filter strings", async () => {
  for (const value of ["", ",4", "1:", "10:4", "-1:4", "1:0,4"]) {
    assert.throws(() => parse("xz", [`--block-list=${value}`]));
  }
  for (const option of ["--filters0=3", "--filters10=3", "--filters", "--filters1=", "--filters=lzma2\0ignored"]) {
    assert.throws(() => parse("xz", [option]));
  }
  await assert.rejects(transform([`--filters=lzma2${" ".repeat(65536)}`]), /exceed codec buffer/);
});

test("XZ rejects missing chains and invalid filter options before publishing bytes", async () => {
  for (const args of [
    ["--block-list=1:4"], ["--filters1=delta", "--block-list=1:4"],
    ["--filters=arm:start=1 lzma2"], ["--filters=delta lzma2", "--filters9=lzma1"],
    ["--filters1=x86 lzma2", "--block-list=4,1:4", "--flush-timeout=1"],
    ["--filters1=lzma2:dict=64MiB", "--block-list=4,1:4", "--memlimit=16MiB", "--no-adjust"],
  ]) {
    const signal = new AbortController().signal;
    const reader = new CodecReader((async function* () { yield plain; })(), signal);
    const output = boundedCodec(reader, { ...parse("xz", args), format: "xz" }, signal);
    await assert.rejects(output.next(), args.join(" "));
  }
});
