import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker, scanMp4Frames, scanMp4Packets } from "./index.js";

for (const [format, width, height] of [["jpeg", 16, 8], ["png", 12, 6]] as const) {
  const bytes = readFileSync(new URL(`./fixtures/m4a-${format}-cover.m4a`, import.meta.url));
  const source = { size: bytes.length, async read(offset: number, length: number) {
    assert.ok(length <= 16384);
    return bytes.subarray(offset, offset + length);
  } };
  it(`enumerates the ${format} attached frame from its source span`, async () => {
    const budget = new MediaBudgetTracker();
    const frames = [];
    for await (const frame of scanMp4Frames(source, { budget })) frames.push(frame);
    const picture = frames.find(frame => frame.stream_index === 1)!;
    assert.ok(picture);
    assert.deepEqual([picture.width, picture.height], [width, height]);
    assert.equal(picture.media_type, "video");
    const packets = [];
    for await (const packet of scanMp4Packets(source)) packets.push(packet);
    const packet = packets.find(row => row.stream_index === 1)!;
    assert.equal(picture.pkt_pos, packet.pos);
    assert.equal(picture.pkt_size, packet.size);
    assert.equal(budget.getStats().decodedFrames, 1);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
  for (const limits of [{ maxPixelsPerFrame: width * height - 1 }, { maxFrames: 0 }, { maxStreams: 1 }]) {
    it(`bounds the ${format} attached frame by ${Object.keys(limits)[0]}`, async () => {
      await assert.rejects(async () => {
        for await (const frame of scanMp4Frames(source, { limits })) void frame;
      },
        { message: new RegExp(Object.keys(limits)[0]!) });
    });
  }
}
