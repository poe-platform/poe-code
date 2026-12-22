import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const plugin = rawAudioAsts().find(ast => ast.id === "s16le")!;
const input = Uint8Array.of(0, 0, 0, 64, 0, 128, 255, 127);
const doc = plugin.parse(input);

for (const audioCodec of ["pcm_s16le", "copy"]) {
  it(`reserves ${audioCodec} output before allocation and retains it for the caller`, t => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: input.length + 3 });
    budget.allocateMemory(3);
    const allocations: number[] = [];
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        allocations.push(args[0]);
        assert.equal(budget.getStats().currentMemoryBytes, input.length + 3);
        return Reflect.construct(target, args);
      }
    }));
    assert.deepEqual(plugin.serialize(doc, { audioCodec, budget }), input);
    assert.deepEqual(allocations, [input.length]);
    assert.equal(budget.getStats().currentMemoryBytes, input.length + 3);
    assert.equal(budget.getStats().peakMemoryBytes, input.length + 3);
    budget.releaseMemory(input.length);
    assert.equal(budget.getStats().currentMemoryBytes, 3);
  });

  it(`rejects ${audioCodec} memory limits before allocation and restores caller accounting`, t => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: input.length + 2 });
    budget.allocateMemory(3);
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct() { return assert.fail("allocated output before memory admission"); }
    }));
    assert.throws(() => plugin.serialize(doc, { audioCodec, budget }), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 3);
    assert.equal(budget.getStats().peakMemoryBytes, input.length + 3);
  });

  it(`releases ${audioCodec} output if allocation fails`, t => {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(3);
    const failure = new RangeError("allocation failed");
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct() { throw failure; }
    }));
    assert.throws(() => plugin.serialize(doc, { audioCodec, budget }), error => error === failure);
    assert.equal(budget.getStats().currentMemoryBytes, 3);
  });

  it(`enforces independent ${audioCodec} output and memory limits without a shared tracker`, () => {
    assert.throws(() => plugin.serialize(doc, { audioCodec, limits: { maxMemoryBytes: 1 } }),
      { limitName: "maxMemoryBytes" });
    assert.throws(() => plugin.serialize(doc, { audioCodec, limits: { maxOutputBytes: input.length - 1 } }),
      { limitName: "maxOutputBytes" });
    const budget = new MediaBudgetTracker({ maxMemoryBytes: input.length, maxOutputBytes: input.length - 1 });
    assert.throws(() => plugin.serialize(doc, { audioCodec, budget }), { limitName: "maxOutputBytes" });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
    assert.deepEqual(plugin.serialize(doc, {
      audioCodec, limits: { maxMemoryBytes: input.length, maxOutputBytes: input.length }
    }), input);
  });
}
