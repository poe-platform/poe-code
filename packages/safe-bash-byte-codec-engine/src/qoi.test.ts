import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {RustQoiDecoder, RustQoiEncoder} from "./qoi.js";

test("QOI decoding matches independent pixels across byte chunks", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/qoi-encode.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [alpha, rgba, payload] = line.split(" ") as [string, string, string];
    const expected = Buffer.from(rgba, "hex"), input = Buffer.concat([Buffer.from(payload, "hex"), Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 99])]);
    if (alpha === "0") for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
    for (const size of [1, 2, 3, 7, 4096]) {
      const decoder = new RustQoiDecoder(expected.length / 4, alpha === "1"), output: Uint8Array[] = [];
      try {
        for (let offset = 0; offset < input.length && !decoder.done; offset += size) output.push(...decoder.push(input.subarray(offset, offset + size), offset + size >= input.length));
        assert.equal(decoder.done, true);
        assert.deepEqual(Buffer.concat(output), expected, `${line}, window=${size}`);
        assert.throws(() => [...decoder.push(new Uint8Array())], /closed/);
      } finally {decoder.close();}
    }
  }
});

test("QOI decoding bounds expanded runs and releases abandoned pushes", () => {
  const input = Buffer.from([...Array.from({length: 1000}, () => 253), 0, 0, 0, 0, 0, 0, 0, 1]);
  const decoder = new RustQoiDecoder(62000, false), chunks = [...decoder.push(input, true)];
  assert.ok(chunks.every(bytes => bytes.length <= 4096));
  assert.equal(Buffer.concat(chunks).length, 62000 * 4);
  assert.ok(Buffer.concat(chunks).every((value, i) => value === (i % 4 === 3 ? 255 : 0)));
  const abandoned = new RustQoiDecoder(62000, false), iterator = abandoned.push(input);
  assert.equal(iterator.next().done, false);
  assert.throws(() => [...abandoned.push(input)], /active/);
  iterator.return(undefined);
  assert.throws(() => [...abandoned.push(input)], /closed/);
});

test("QOI decoding rejects invalid dimensions, runs, markers and partial opcodes", () => {
  for (const count of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => new RustQoiDecoder(count, true), /pixel count/);
  for (const bytes of [[254, 18], [255, 18, 52, 86], [128], [192], [193], [192, 1]]) {
    const decoder = new RustQoiDecoder(1, true);
    assert.throws(() => [...decoder.push(Uint8Array.from(bytes), true)], /QOI/);
    assert.throws(() => [...decoder.push(new Uint8Array())], /closed/);
  }
});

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
