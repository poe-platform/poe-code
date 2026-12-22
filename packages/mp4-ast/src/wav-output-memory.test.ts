import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parseWav, serializeWav } from "./containers/adapters.js";
import { BinaryWriter } from "./binary.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFmpeg 7.0.2: mono PCM16 at 8000 Hz, 8448 repeating payload bytes.
const input = new Uint8Array(8492);
input.set(Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"));
for (let i = 44; i < input.length; i++) input[i] = (i - 44) % 256;

for (const decoded of [false, true]) {
  const doc = parseWav(input, { decodeAudio: decoded });
  for (const bitexact of [false, true]) {
    const metadata = bitexact ? {} : { encoder: "Lavf61.1.100" };
    it(`admits ${decoded ? "encoded" : "copied"} PCM and WAV output before allocation (${bitexact ? "bitexact" : "metadata"})`, () => {
      assert.throws(() => serializeWav(doc, { metadata, limits: { maxMemoryBytes: 1 } }),
        { limitName: "maxMemoryBytes" });
      const budget = new MediaBudgetTracker();
      budget.allocateMemory(19);
      const bytes = serializeWav(doc, { metadata, budget });
      assert.equal(createHash("sha256").update(bytes).digest("hex"), bitexact
        ? "0d10a2b49fd47d39bd08982fbc7db83c257ee85ea75cfe8b30e0949ca605d70d"
        : "62f60f2a29424b1bcae68792eecfafadc3041c5d687b6ca187387fa5222865f4");
      assert.equal(budget.getStats().currentMemoryBytes, 19 + bytes.length);
      assert.ok(budget.getStats().peakMemoryBytes >= 19 + 8448 + 2 * bytes.length);
      const peak = budget.getStats().peakMemoryBytes;
      const exact = new MediaBudgetTracker({ maxMemoryBytes: peak });
      exact.allocateMemory(19);
      assert.deepEqual(serializeWav(doc, { metadata, budget: exact }), bytes);
      const limited = new MediaBudgetTracker({ maxMemoryBytes: peak - 1 });
      limited.allocateMemory(19);
      assert.throws(() => serializeWav(doc, { metadata, budget: limited }), { limitName: "maxMemoryBytes" });
      assert.equal(limited.getStats().currentMemoryBytes, 19);
    });
  }

  it(`rejects ${decoded ? "encoded" : "copied"} PCM before allocating storage`, t => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 8447 });
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct() { return assert.fail("allocated PCM before memory admission"); }
    }));
    assert.throws(() => serializeWav(doc, { budget }), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("admits the writer and returned copy separately, and releases storage on failures", t => {
  const doc = parseWav(input);
  for (const maxMemoryBytes of [8448 + 8492 - 1, 8448 + 2 * 8492 - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    const copy = t.mock.method(BinaryWriter.prototype, "toUint8Array", () => assert.fail("output copied before admission"));
    assert.throws(() => serializeWav(doc, { budget }), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    copy.mock.restore();
  }
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(19);
  const failure = new RangeError("allocation failed");
  t.mock.method(BinaryWriter.prototype, "toUint8Array", () => { throw failure; });
  assert.throws(() => serializeWav(doc, { budget }), error => error === failure);
  assert.equal(budget.getStats().currentMemoryBytes, 19);
});

for (const size of [8448, 8492]) {
  it(`reserves ${size} bytes before allocation and restores accounting if allocation fails`, t => {
    const doc = parseWav(input);
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(19);
    const failure = new RangeError("allocation failed");
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === size) {
          assert.equal(budget.getStats().currentMemoryBytes, 19 + size + (size === 8492 ? 8448 : 0));
          throw failure;
        }
        return Reflect.construct(target, args);
      }
    }));
    assert.throws(() => serializeWav(doc, { budget }), error => error === failure);
    assert.equal(budget.getStats().currentMemoryBytes, 19);
  });
}

it("retains headerless PCM and enforces independent output and CPU limits", () => {
  const doc = parseWav(input);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8448 });
  assert.deepEqual(serializeWav(doc, { writeHeader: false, budget }), input.subarray(44));
  assert.equal(budget.getStats().currentMemoryBytes, 8448);
  for (const writeHeader of [false, true]) {
    for (const limits of [{ maxOutputBytes: 8447 }, { maxCpuMs: -1 }]) {
      const limited = new MediaBudgetTracker(limits);
      assert.throws(() => serializeWav(doc, { writeHeader, budget: limited }),
        { limitName: "maxCpuMs" in limits ? "maxCpuMs" : "maxOutputBytes" });
      assert.equal(limited.getStats().currentMemoryBytes, 0);
    }
  }
});

it("admits WAV metadata before encoding and restores the caller on denial", t => {
  const doc = parseWav(input);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8448 + 3 });
  t.mock.method(TextEncoder.prototype, "encode", () => assert.fail("metadata encoded before admission"));
  assert.throws(() => serializeWav(doc, { budget, metadata: { title: "🎵" } }), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const format of ["wav", "w64"] as const) {
  it(`accounts for copied ${format} output without charging borrowed input format bytes`, () => {
    const doc = parseWav(input, { decodeAudio: false });
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(input.length);
    const bytes = serializeWav(doc, { audioCodec: "copy", budget }, format);
    assert.deepEqual(parseWav(bytes).tracks[0]!.decodedAudio!.channelData, parseWav(input).tracks[0]!.decodedAudio!.channelData);
    assert.equal(budget.getStats().currentMemoryBytes, input.length + bytes.length);
    assert.throws(() => serializeWav(doc, { audioCodec: "copy", limits: { maxMemoryBytes: 1 } }, format),
      { limitName: "maxMemoryBytes" });
  });
}

it("bounds peak-only output by the envelope size instead of the PCM scratch size", () => {
  const doc = parseWav(input);
  const output = serializeWav(doc, { writePeak: "only", bitexact: true });
  assert.ok(output.length < 8448);
  assert.deepEqual(serializeWav(doc, {
    writePeak: "only", bitexact: true, limits: { maxOutputBytes: output.length }
  }), output);
});
