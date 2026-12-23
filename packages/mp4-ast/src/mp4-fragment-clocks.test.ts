import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, parseMp4, parseMp4Boxes, serializeMp4, scanMp4Packets, MediaBudgetTracker } from "./index.js";

for (const segmentIndex of ["global", "fragment"] as const) {
  for (const clock of ["both", "sidx", "tfdt", "neither"] as const) {
    it(`selects ${segmentIndex} fragment clocks with ${clock} available`, async () => {
      const doc = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 6, fps: 2, includeAudio: false }));
      const video = doc.tracks[0]!;
      const tracks = [1, 2].map(id => ({ ...video, id,
        samples: video.samples.map((sample, index) => ({ ...sample, isKeyframe: index % 2 === 0 }))
      }));
      const bytes = serializeMp4({ ...doc, tracks }, { fragmented: true, fragmentKeyframes: true, segmentIndex });
      const boxes = parseMp4Boxes(bytes);
      for (const box of boxes) {
        if (box.type === "sidx") {
          if (clock === "tfdt" || clock === "neither") bytes.set(new TextEncoder().encode("free"), box.offset + 4);
          const view = new DataView(box.payload.buffer, box.payload.byteOffset, box.payload.byteLength);
          // Distinct origins per track detect accidental cross-track index reuse.
          view.setBigUint64(12, view.getBigUint64(12) + BigInt(view.getUint32(8) * view.getUint32(4)));
        }
        if (clock === "sidx" || clock === "neither") for (const traf of box.children ?? []) {
          for (const child of traf.children ?? []) if (child.type === "tfdt") bytes.set(new TextEncoder().encode("free"), child.offset + 4);
        }
      }
      for (const useTfdt of [true, false]) {
        const expected = tracks.flatMap((track, index) => track.samples.map(sample => {
          const shift = clock === "sidx" || clock === "both" && !useTfdt ? track.id * track.timescale : 0;
          return [index, sample.pts + shift, sample.dts + shift];
        }));
        const resident = parseMp4(bytes, { useTfdt });
        assert.deepEqual(resident.tracks.flatMap((track, index) => track.samples.map(sample => [index, sample.pts, sample.dts])), expected);
        const budget = new MediaBudgetTracker({ maxMemoryBytes: 32768 });
        const packets = [];
        for await (const packet of scanMp4Packets({ size: bytes.length, async read(offset, length) {
          assert.ok(length <= 16384);
          return bytes.subarray(offset, offset + Math.min(length, 7));
        } }, { useTfdt, budget })) packets.push([packet.stream_index, packet.pts, packet.dts]);
        // Clock assertions compare each track; packet scans now interleave tracks.
        assert.deepEqual(packets.sort((a, b) => a[0]! - b[0]!), expected);
        assert.equal(budget.getStats().currentMemoryBytes, 0);
      }
    });
  }
}
