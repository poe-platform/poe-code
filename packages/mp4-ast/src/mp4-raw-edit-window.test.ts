import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { probeMp4, probeMp4Source, scanMp4Packets } from './index.js';

// Native FFmpeg 7.0.2 RGB24 MOV: 4 fps, pixels (i * 31 + 17) % 256.
// Recorded ffprobe packets have duration 4096, media timescale 16384, and
// positions 36 + frame * width * height * 3. Edits use movie timescale 1000.
for (const [frameCount, width, height, elstOffset] of [[3, 8, 6, 692], [8, 32, 24, 18692]] as const) {
  const fixture = readFileSync(new URL(`./fixtures/raw-mov-${frameCount}-frames.mov`, import.meta.url));
  for (const [name, first, end, gap] of [
    ['plain', 0, frameCount, 0],
    ['gap', 0, frameCount, 500],
    ['start trim', 1, frameCount, 0],
    ['gap and start trim', 1, frameCount, 500],
    ['end trim', 0, 2, 0],
    ['middle window', 1, 2, 0]
  ] as const) {
    // Keep native payload and sample tables; update edits and presentation headers.
    const bytes = Uint8Array.from(fixture);
    const view = new DataView(bytes.buffer);
    view.setUint32(elstOffset - 192, gap + (end - first) * 250); // mvhd duration
    view.setUint32(elstOffset - 80, gap + (end - first) * 250); // tkhd duration
    view.setUint32(elstOffset + 16, gap);
    view.setUint32(elstOffset + 28, (end - first) * 250);
    view.setInt32(elstOffset + 32, first * 4096);
    const expected = Array.from({ length: end - first }, (_, i) => ({
      pts: i * 4096 + gap * 16384 / 1000,
      dts: i * 4096 + gap * 16384 / 1000,
      duration: 4096,
      pos: String(36 + (i + first) * width * height * 3)
    }));
    const source = { size: bytes.length, async read(offset: number, length: number) {
      return bytes.subarray(offset, offset + Math.min(length, 17));
    } };

    for (const route of ['shared', 'resident'] as const) it(`selects raw MOV packets: ${frameCount} frames, ${name}, ${route}`, async () => {
      const records = route === 'resident' ? probeMp4(bytes, { showPackets: true })
        : await probeMp4Source(source, { showPackets: true });
      const packets = [];
      for await (const packet of records.packets!) packets.push(packet);
      assert.deepEqual(packets.map(({ pts, dts, duration, pos }) => ({ pts, dts, duration, pos })), expected);
      for await (const stream of records.streams) {
        assert.equal(stream.nb_frames, String(frameCount));
        assert.equal(stream.nb_read_packets, String(expected.length));
        assert.equal(stream.nb_read_frames, String(expected.length));
      }
    });

    if (name === 'middle window') for (const options of [{ ignoreEditList: true }, { advancedEditList: false }]) {
      it(`retains all raw MOV packets when edit selection is disabled: ${frameCount}, ${JSON.stringify(options)}`, async () => {
        const packets = [];
        for await (const packet of scanMp4Packets(source, options)) packets.push(packet);
        assert.equal(packets.length, frameCount);
        assert.equal(packets[0]!.pts, options.ignoreEditList ? 0 : -4096);
      });
    }
  }
}
