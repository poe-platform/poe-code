import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeWavSource, wavAst } from "./index.js";

const input = readFileSync(new URL("./fixtures/wav-jpeg-cover.wav", import.meta.url));
for (const afterData of [false, true]) {
  it(`emits one JPEG frame from bounded WAV reads, ID3 after data=${afterData}`, async () => {
    const bytes = afterData
      ? Buffer.concat([input.subarray(0, 36), input.subarray(354), input.subarray(36, 354)]) : input;
    const dataStart = afterData ? 44 : 362;
    const reads: [number, number][] = [];
    const result = await probeWavSource({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 16384);
      assert.ok(offset + length <= dataStart || offset >= dataStart + 1600);
      const end = offset + Math.min(length, 7);
      reads.push([offset, end]);
      return bytes.subarray(offset, end);
    } }, { showFrames: true });
    assert.equal(result.packets, undefined);
    const frames = Array.from(result.frames!);
    assert.deepEqual(frames.filter(frame => frame.stream_index === 1).map(({ stream_index, width, height }) =>
      ({ stream_index, width, height })), [{ stream_index: 1, width: 16, height: 8 }]);
    assert.deepEqual(frames.filter(frame => frame.stream_index === 0).map(({ pts, nb_samples, pkt_size }) =>
      ({ pts, nb_samples, pkt_size })), [
      { pts: 0, nb_samples: 512, pkt_size: "1024" }, { pts: 512, nb_samples: 288, pkt_size: "576" }
    ]);
    const pictureStart = afterData ? 1691 : 83;
    assert.equal(reads.reduce((sum, [start, end]) =>
      sum + Math.max(0, Math.min(end, pictureStart + 270) - Math.max(start, pictureStart)), 0), 270);
    assert.deepEqual(frames.filter(frame => frame.stream_index === 1),
      wavAst().probe(bytes, { showFrames: true }).frames!.filter(frame => frame.stream_index === 1));
  });
}
