import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseMp4, probeMp4, scanMp4Packets, serializeSubtitleDocument } from './index.js';
import oracle from './fixtures/subtitle-packets.json' with { type: 'json' };

// PyAV/libavformat authored and independently demuxed these native tx3g files.
// The final zero-duration clearing sample lies outside the movie edit.
for (const fixture of oracle) for (const padded of [false, true]) {
  const original = readFileSync(new URL(`./fixtures/subtitle-${fixture.name}.mp4`, import.meta.url));
  const free = Buffer.alloc(padded ? 300008 : 0);
  if (padded) { free.writeUInt32BE(free.length); free.write('free', 4); }
  const bytes = Buffer.concat([original, free]);
  for (const route of ['resident', 'source']) it(`preserves native timed-text packets: ${fixture.name}, ${route}, padded=${padded}`, async () => {
    const packets = route === 'resident' ? [...probeMp4(bytes, { showPackets: true }).packets!] : [];
    if (route === 'source') for await (const packet of scanMp4Packets({
      size: bytes.length,
      async read(offset, length) {
        assert.ok(length <= 16384);
        return bytes.subarray(offset, offset + Math.min(length, 7));
      }
    })) packets.push(packet);
    assert.deepEqual(packets.map(packet => {
      const pos = Number(packet.pos), size = Number(packet.size);
      const payload = bytes.subarray(pos, pos + size);
      assert.equal(packet.codec_type, 'subtitle');
      assert.equal(packet.stream_index, 0);
      assert.equal(packet.dts, packet.pts);
      assert.equal(packet.pts_time, (packet.pts! / 1000).toFixed(6));
      assert.equal(packet.duration_time, (packet.duration! / 1000).toFixed(6));
      return { pos, size, pts: packet.pts, duration: packet.duration,
        hex: payload.toString('hex'), sha256: createHash('sha256').update(payload).digest('hex') };
    }), fixture.packets);
  });
}

it('keeps styled subtitle decoding separate from packet probing', () => {
  const bytes = readFileSync(new URL('./fixtures/subtitle-style-zero.mp4', import.meta.url));
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(parseMp4(bytes), 'srt')),
    '1\n00:00:00,000 --> 00:00:00,500\nDraft <i>Café</i>\n\n');
});
