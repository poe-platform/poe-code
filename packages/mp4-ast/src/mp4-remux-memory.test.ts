import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv } from "./containers/mkv.js";
import { serializeMp4 } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

const input = readFileSync(new URL("./fixtures/mkv-remux-memory.mkv", import.meta.url));
const document = parseMkv(input, { decodeAudio: false });

const cases = [
  { options: { faststart: false }, sha256: "c8630d7465aa8d948be4a27f87ef5b9f882ca6d3c7a4268fc991178af8ae464d" },
  { options: { faststart: true }, sha256: "dc8d7fca433ecefcd19449547814800f2379dcb18da093d33f3d53739101242d" },
  { options: { fragmented: true }, sha256: "a95c0a146e030f7d573a7350ca2111811334830d3de53f0309ac0470921123a9" }
];
for (const { options, sha256 } of cases) {
  it(`admits MP4 working buffers before allocation (${JSON.stringify(options)})`, () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: input.length * 2 });
    budget.allocateMemory(input.length);
    assert.throws(() => serializeMp4(document, { ...options, budget }), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, input.length);
  });

  it(`retains only the MP4 result and preserves bytes at the exact admitted peak (${JSON.stringify(options)})`, () => {
    const control = serializeMp4(document, options);
    assert.equal(createHash("sha256").update(control).digest("hex"), sha256);
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(input.length);
    const output = serializeMp4(document, { ...options, budget });
    assert.deepEqual(output, control);
    assert.equal(budget.getStats().currentMemoryBytes, input.length + output.length);
    const peak = budget.getStats().peakMemoryBytes;
    for (const limit of [peak - 1, peak]) {
      const bounded = new MediaBudgetTracker({ maxMemoryBytes: limit });
      bounded.allocateMemory(input.length);
      if (limit === peak) assert.deepEqual(serializeMp4(document, { ...options, budget: bounded }), control);
      else {
        assert.throws(() => serializeMp4(document, { ...options, budget: bounded }), /maxMemoryBytes/);
        assert.equal(bounded.getStats().currentMemoryBytes, input.length);
      }
    }
    for (const track of document.tracks) for (const sample of track.samples) assert.equal(sample.data.buffer, input.buffer);
  });
}

it("admits Matroska's synthesized AAC header without charging borrowed packets", () => {
  assert.throws(() => parseMkv(input, { limits: { maxMemoryBytes: 1 }, decodeAudio: false }), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker();
  const parsed = parseMkv(input, { budget, decodeAudio: false });
  const header = parsed.tracks.find(track => track.type === "audio")!.codecDescriptions[0]!.esds!.rawEsdsBytes;
  assert.equal(budget.getStats().currentMemoryBytes, header.buffer.byteLength);
  for (const track of parsed.tracks) for (const sample of track.samples) assert.equal(sample.data.buffer, input.buffer);
});

it("rejects the first MP4 buffer before allocation", t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      assert.notEqual(typeof args[0], "number", "allocated before admission");
      return Reflect.construct(target, args);
    }
  }));
  assert.throws(() => serializeMp4(document, { budget }), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const limits of [{ maxOutputBytes: 1 }, { maxCpuMs: -1 }]) {
  it(`releases MP4 temporary storage after ${JSON.stringify(limits)}`, () => {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(7);
    assert.throws(() => serializeMp4(document, { budget }), new RegExp(Object.keys(limits)[0]!));
    assert.equal(budget.getStats().currentMemoryBytes, 7);
  });
}
