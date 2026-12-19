import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/ico-bmp-formats.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe WASM 5.1.4 formats for 32-bit DIB and RGBA PNG ICO entries.
for (const { name, inputHex, formats } of fixtures) {
  it(`reports ${name} ICO formats in directory order and retains RGBA rendering pixels`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const doc = icoAst().parse(bytes);
    assert.deepEqual(doc.tracks.map(track => track.codecDescriptions[0]!.pixFmt), formats);
    assert.deepEqual(icoAst().probe(bytes).streams.map(stream => stream.pix_fmt), formats);
    for (const [page, track] of doc.tracks.entries()) {
      const frame = track.decodedVideoFrames![0]!;
      const size = page === 0 ? 4 : 8;
      assert.equal(frame.width, size);
      assert.equal(frame.height, size);
      assert.equal(frame.data.length, size * size * 4);
      assert.deepEqual([...frame.data.subarray(0, 4)], formats[page] === "bgra"
        ? [129, 92, 55, 166] : [55, 92, 129, 166]);
    }
  });
}

it("enforces pixel, cumulative memory, frame and CPU limits for mixed DIB/PNG entries", () => {
  const bytes = Buffer.from(fixtures[1]!.inputHex, "hex");
  for (const limits of [{ maxPixelsPerFrame: 63 }, { maxMemoryBytes: 453 }, { maxFrames: 1 }, { maxCpuMs: -1 }]) {
    assert.throws(() => icoAst().parse(bytes, { budget: new MediaBudgetTracker(limits) }),
      { name: "MediaLimitExceededError", limitName: Object.keys(limits)[0] });
  }
  assert.equal(icoAst().parse(bytes, { budget: new MediaBudgetTracker({ maxPixelsPerFrame: 64, maxMemoryBytes: 454, maxFrames: 2 }) }).tracks.length, 2);
});
