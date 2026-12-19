import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { MediaBudgetTracker, MediaLimitExceededError } from "./types.js";

const bytes = Uint8Array.from(Buffer.from(
  "595556344d50454732205734204832204632353a312049702041313a3120433432306a7065670a" +
  "4652414d450a000102030405060708090a0b4652414d450a0102030405060708090a0b0c" +
  "4652414d450a02030405060708090a0b0c0d4652414d450a030405060708090a0b0c0d0e", "hex"));

it("admits each Y4M RGBA frame before allocation, independently of input storage", t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      assert.notEqual(args[0], 32, "RGBA allocated before memory admission");
      return Reflect.construct(target, args);
    }
  }));
  assert.throws(() => y4mAst().parse(bytes, { budget }),
    (error: unknown) => error instanceof MediaLimitExceededError && error.limitName === "maxMemoryBytes" && error.actualValue === 32);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("retains all four decoded frames in the parser caller's budget without charging packet views twice", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128 });
  const doc = y4mAst().parse(bytes, { budget });
  const track = doc.tracks[0]!;
  assert.equal(budget.getStats().currentMemoryBytes, 128);
  assert.equal(budget.getStats().peakMemoryBytes, 128);
  assert.deepEqual(track.samples.map(sample => sample.offset), [45, 63, 81, 99]);
  for (const [index, frame] of track.decodedVideoFrames!.entries()) {
    assert.equal(frame.data.byteLength, 32);
    assert.equal(frame.data, track.samples[index]!.data);
    assert.equal(frame.native!.pixels.buffer, bytes.buffer);
  }
});

it("releases partially parsed frames when a later frame exceeds the shared budget", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 134 });
  budget.allocateMemory(7);
  assert.throws(() => y4mAst().parse(bytes, { budget }),
    (error: unknown) => error instanceof MediaLimitExceededError && error.actualValue === 135);
  assert.equal(budget.getStats().currentMemoryBytes, 7);
});

it("releases Y4M probe frames on success and partial failure while preserving other reservations", () => {
  for (const memory of [8, 134, 135]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: memory });
    budget.allocateMemory(7);
    if (memory < 135) {
      assert.throws(() => y4mAst().probe(bytes, { budget, showPackets: true }), /maxMemoryBytes/);
    } else {
      const result = y4mAst().probe(bytes, { budget, showPackets: true });
      assert.deepEqual(result.packets!.map(packet => packet.pos), ["45", "63", "81", "99"]);
      assert.equal(budget.getStats().peakMemoryBytes, 135);
      assert.deepEqual(result.packetData!.get("45:12"), bytes.subarray(45, 57));
    }
    assert.equal(budget.getStats().currentMemoryBytes, 7);
  }
  assert.throws(() => y4mAst().probe(bytes, { limits: { maxMemoryBytes: 1 } }), /maxMemoryBytes/);
});
