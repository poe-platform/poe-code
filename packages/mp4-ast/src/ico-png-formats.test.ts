import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/ico-png-formats.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe WASM 5.1.4 formats for independent PNGs inside ICO directories.
for (const { name, inputHex, formats } of fixtures) {
  it(`reports native ${name} PNG formats while retaining RGBA rendering pixels`, () => {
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
      assert.deepEqual([...frame.data.subarray(0, 4)], formats[page] === "gray"
        ? [55, 55, 55, 255] : [55, 92, 129, formats[page] === "rgba" ? 166 : 255]);
    }
  });
}

it("enforces pixel, cumulative memory, frame and CPU limits across ICO entries", () => {
  const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "rgba-rgb")!.inputHex, "hex");
  for (const limits of [{ maxPixelsPerFrame: 63 }, { maxMemoryBytes: 319 }, { maxFrames: 1 }, { maxCpuMs: -1 }]) {
    assert.throws(() => icoAst().parse(bytes, { budget: new MediaBudgetTracker(limits) }),
      { name: "MediaLimitExceededError", limitName: Object.keys(limits)[0] });
  }
  assert.equal(icoAst().parse(bytes, { budget: new MediaBudgetTracker({ maxPixelsPerFrame: 64, maxMemoryBytes: 320, maxFrames: 2 }) }).tracks.length, 2);
});
