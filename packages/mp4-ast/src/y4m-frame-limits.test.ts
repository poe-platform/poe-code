import assert from "node:assert/strict";
import { it } from "node:test";
import { parseY4m, y4mAst } from "./containers/adapters.js";
import { MediaBudgetTracker, MediaLimitExceededError } from "./types.js";

const input = Buffer.from(
  "595556344d504547322057342048322046373a332049702041313a3120433432306a7065672058434f4c4f5252414e47453d4c494d495445440a" +
  "4652414d450a001040ebff5191d25aaaf0364652414d450a001040ebff5191d261a1e3414652414d450a001040ebff5191d26898d64c", "hex");

for (const [limits, allocations, actual] of [
  [{ maxFrames: 2 }, 2, 3],
  [{ maxPixelsPerFrame: 7 }, 0, 8],
  [{ maxMemoryBytes: 95 }, 2, 96]
] as const) {
  it(`rejects Y4M ${Object.keys(limits)[0]} before allocating the unadmitted frame`, t => {
    const budget = new MediaBudgetTracker(limits);
    let allocated = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === 32) {
          allocated++;
          assert.ok(allocated <= allocations, "RGBA allocation preceded admission");
        }
        return Reflect.construct(target, args);
      }
    }));
    assert.throws(() => y4mAst().parse(input, { budget }), (error: unknown) => {
      assert.ok(error instanceof MediaLimitExceededError);
      assert.equal(error.limitName, Object.keys(limits)[0]);
      assert.equal(error.actualValue, actual);
      return true;
    });
    assert.equal(allocated, allocations);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("accounts accepted Y4M frames once and preserves plane bytes and rational timestamps", () => {
  const budget = new MediaBudgetTracker({ maxFrames: 3, maxPixelsPerFrame: 8, maxMemoryBytes: 96 });
  const track = parseY4m(input, { budget }).tracks[0]!;
  assert.equal(budget.getStats().decodedFrames, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 96);
  assert.equal(budget.getStats().peakMemoryBytes, 96);
  assert.equal(track.timescale, 7);
  assert.deepEqual(track.samples.map(({ pts, dts, duration }) => ({ pts, dts, duration })),
    [0, 3, 6].map(pts => ({ pts, dts: pts, duration: 3 })));
  for (const [index, frame] of track.decodedVideoFrames!.entries()) {
    assert.equal(frame.ptsSeconds, index * 3 / 7);
    assert.equal(frame.durationSeconds, 3 / 7);
    assert.deepEqual(frame.native!.pixels, input.subarray(64 + index * 18, 76 + index * 18));
    assert.equal(frame.data, track.samples[index]!.data);
  }
});

it("does not charge incomplete Y4M frames", () => {
  const budget = new MediaBudgetTracker({ maxFrames: 0, maxPixelsPerFrame: 0, maxMemoryBytes: 0 });
  assert.equal(parseY4m(input.subarray(0, 75), { budget }).tracks[0]!.samples.length, 0);
  assert.equal(budget.getStats().decodedFrames, 0);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
