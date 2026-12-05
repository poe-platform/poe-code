import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { encodePackBits } from "./index.js";
import { byteCodecRuntime } from "./runtime.js";

test("PackBits preserves packets across Wasm windows with owned bounded output", () => {
  const input = Uint8Array.from({length: 150000}, (_, i) => i % 499 < 255 ? 19 : i % 256);
  const parts = [...encodePackBits(input)];
  assert.ok(parts.every(part => part.length <= 65536 && part.buffer.byteLength === part.length));
  assert.equal(createHash("sha256").update(Buffer.concat(parts)).digest("hex"), "f802d01ed74664d6aee568bf9a4b387670e3e130770afbd4ff2e52d985ac7122");
  assert.equal(input[0], 19);
  input.fill(0);
  assert.equal(createHash("sha256").update(Buffer.concat(parts)).digest("hex"), "f802d01ed74664d6aee568bf9a4b387670e3e130770afbd4ff2e52d985ac7122");
});

test("PackBits output survives interleaving and memory growth without native sessions", () => {
  const input = Uint8Array.from({length: 140000}, (_, i) => i % 256);
  const expected = Buffer.concat([...encodePackBits(input)]);
  const iterator = encodePackBits(input), first = iterator.next();
  assert.equal(first.done, false);
  byteCodecRuntime().memory.grow(1);
  assert.deepEqual(Buffer.concat([...encodePackBits(new Uint8Array(128).fill(7))]), Buffer.from([129, 7]));
  assert.deepEqual(Buffer.concat([first.value!, ...iterator]), expected);
  const cancelled = encodePackBits(input);
  cancelled.next(); cancelled.return(undefined);
  assert.deepEqual([...encodePackBits(new Uint8Array())], []);
  assert.throws(() => encodePackBits(new Uint16Array() as unknown as Uint8Array).next(), /Uint8Array/);
});


test("PDF RunLength encodes pairs at packet starts while retaining pairs within literals", () => {
  assert.deepEqual([...encodePackBits(Uint8Array.of(7, 7), true)], [Uint8Array.of(255, 7)]);
  assert.deepEqual([...encodePackBits(Uint8Array.of(1, 2, 2), true)], [Uint8Array.of(2, 1, 2, 2)]);
});
