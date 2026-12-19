import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseMp4, probeMp4, scanMp4Frames, scanMp4Packets } from './index.js';

// Independently encoded H.264 B frames. CTTS v1: [0,200,-100,-100,100,-100];
// unsigned control: [200,400,100,100,300,100]. Neither has a positive media edit.
// Packet expectations agree with FFmpeg n7.0.2 mov_update_dts_shift.
for (const fixture of ['signed', 'noedit']) {
  const bytes = readFileSync(new URL(`./fixtures/ctts-${fixture}.mp4`, import.meta.url));
  const pts = fixture === 'signed' ? [0, 300, 100, 200, 500, 400] : [200, 500, 300, 400, 700, 600];
  const dts = fixture === 'signed' ? [-100, 0, 100, 200, 300, 400] : [0, 100, 200, 300, 400, 500];
  const sizes = [724, 27, 19, 16, 51, 16];
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.subarray(offset, offset + Math.min(length, 37)); } };
  const syncSamples = () => {
    const keys = new Set<number>();
    return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
  };
  for (const route of ['retained', 'source']) it(`preserves ${fixture} CTTS presentation timing and demux DTS: ${route}`, async () => {
    const packets = route === 'retained' ? [...probeMp4(bytes, { showPackets: true }).packets!] : [];
    if (route === 'source') for await (const packet of scanMp4Packets(source, { syncSamples })) packets.push(packet);
    assert.deepEqual(packets.map(p => p.pts), pts);
    assert.deepEqual(packets.map(p => p.dts), dts);
    assert.deepEqual(packets.map(p => p.dts_time), dts.map(n => (n / 1000).toFixed(6)));
    assert.deepEqual(packets.map(p => Number(p.size)), sizes);
    assert.deepEqual(packets.map(p => p.duration), Array(6).fill(100));
  });
  it(`preserves ${fixture} decoded presentation order`, async () => {
    const frames = parseMp4(bytes, { decodeFrames: true }).tracks[0]!.decodedVideoFrames!;
    const display = [...pts].sort((a, b) => a - b);
    assert.deepEqual(frames.map(f => Math.round(f.ptsSeconds * 1000)), display);
    const scanned = [];
    for await (const frame of scanMp4Frames(source, { syncSamples })) scanned.push(frame.pts);
    assert.deepEqual(scanned, display);
  });
}
