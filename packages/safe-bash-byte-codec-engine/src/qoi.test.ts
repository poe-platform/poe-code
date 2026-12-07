import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {RustQoiEncoder} from "./qoi.js";

test("QOI encoding matches independent opcodes across pixel chunks", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/qoi-encode.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [alpha, rgba, payload] = line.split(" ") as [string, string, string];
    const input = Buffer.from(rgba, "hex");
    for (const pixels of [1, 2, 7, 62, 1024]) {
      const encoder = new RustQoiEncoder(alpha === "1"), output: Uint8Array[] = [];
      try {
        for (let offset = 0; offset < input.length; offset += pixels * 4) output.push(...encoder.push(input.subarray(offset, offset + pixels * 4)));
        output.push(...encoder.push(new Uint8Array(), true));
        assert.deepEqual(Buffer.concat(output), Buffer.from(payload, "hex"), `${line}, window=${pixels}`);
        assert.throws(() => [...encoder.push(new Uint8Array())], /closed/);
      } finally {encoder.close();}
    }
  }
});

test("QOI color indexes survive Wasm transfer boundaries and caller chunks", () => {
  const pixels = 17001, input = new Uint8Array(pixels * 4);
  for (let i = 0; i < pixels; i++) input.set(i % 2 ? [16, 240, 80, 255] : [128, 64, 32, 255], i * 4);
  const expected = Buffer.from([254, 128, 64, 32, 254, 16, 240, 80, ...Array.from({length: pixels - 2}, (_, i) => i % 2 ? 5 : 21)]);
  for (const window of [input.length, 4092, 16384]) {
    const encoder = new RustQoiEncoder(false), output: Uint8Array[] = [];
    try {
      for (let offset = 0; offset < input.length; offset += window) output.push(...encoder.push(input.subarray(offset, offset + window), offset + window >= input.length));
      assert.deepEqual(Buffer.concat(output), expected);
      assert.ok(output.every(bytes => bytes.length <= 20481));
    } finally {encoder.close();}
  }
});

test("QOI encoding validates pixels and closes abandoned pushes", () => {
  const encoder = new RustQoiEncoder(true);
  assert.throws(() => [...encoder.push(new Uint8Array(3))], /RGBA/);
  assert.throws(() => [...encoder.push([] as unknown as Uint8Array)], TypeError);
  const iterator = encoder.push(Uint8Array.of(17, 34, 51, 128));
  assert.equal(iterator.next().done, false);
  assert.throws(() => [...encoder.push(new Uint8Array())], /active/);
  iterator.return(undefined);
  assert.throws(() => [...encoder.push(new Uint8Array())], /closed/);
  encoder.close();
});
