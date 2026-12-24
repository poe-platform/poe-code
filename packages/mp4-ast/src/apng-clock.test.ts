import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { apngAst } from "./containers/apng.js";

// Independently packed APNG: red 4x2 canvas, green left patch, blue right patch.
// FFmpeg n7.0.2 apngdec.c quantizes each delay in a 1/100000 clock before
// accumulating PTS; a zero numerator defaults to 1/15, a zero denominator to 100.
const fixture = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAACGFjVEwAAAADAAAAAbnqilYAAAAaZmNUTAAAAAAAAAAEAAAAAgAAAAAAAAAAAAAACgAASOj+owAAABJJREFUeJxj+M/A8B8ZM6ALAAAPIQ/xBDfGnwAAABpmY1RMAAAAAQAAAAIAAAACAAAAAAAAAAAAAAAKAABORx9kAAAAEmZkQVQAAAACeJxjYPgPhTAGAEPOB/neaCfZAAAAGmZjVEwAAAADAAAAAgAAAAIAAAACAAAAAAAAAAoAAPu9dUwAAAAUZmRBVAAAAAR4nGNgYPj/H4KhDAA/0gf5cTR2RQAAAABJRU5ErkJggg==";
const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
const hashes = [
  Array(8).fill(red).flat(),
  [green, green, red, red, green, green, red, red].flat(),
  [green, green, blue, blue, green, green, blue, blue].flat()
].map(frame => createHash("md5").update(Buffer.from(frame)).digest("hex"));

for (const { name, delays, pts, durations } of [
  { name: "zero numerators", delays: [[0, 10], [0, 10], [0, 10]], pts: [0, 6667, 13334], durations: [6667, 6667, 6667] },
  { name: "half-tick delays", delays: [[23, 40000], [23, 40000], [23, 40000]], pts: [0, 58, 116], durations: [58, 58, 58] },
  { name: "fractional delays", delays: [[1, 3], [1, 7], [2, 11]], pts: [0, 33333, 47619], durations: [33333, 14286, 18182] },
  { name: "zero denominators", delays: [[1, 0], [2, 0], [0, 0]], pts: [0, 1000, 3000], durations: [1000, 2000, 6667] },
  { name: "ordinary delays", delays: [[1, 10], [2, 10], [3, 10]], pts: [0, 10000, 30000], durations: [10000, 20000, 30000] }
]) {
  test(`APNG demux preserves native clock and pixels for ${name}`, () => {
    const input = Buffer.from(fixture, "base64");
    let frame = 0;
    for (let offset = 8; offset < input.length;) {
      const length = input.readUInt32BE(offset);
      if (input.toString("ascii", offset + 4, offset + 8) === "fcTL") {
        const [numerator, denominator] = delays[frame++]!;
        input.writeUInt16BE(numerator!, offset + 28);
        input.writeUInt16BE(denominator!, offset + 30);
        input.writeUInt32BE(crc32(input.subarray(offset + 4, offset + 8 + length)), offset + 8 + length);
      }
      offset += length + 12;
    }
    assert.equal(frame, 3);
    const doc = apngAst().parse(input);
    const track = doc.tracks[0]!;
    assert.equal(doc.timescale, 100000);
    assert.equal(track.timescale, 100000);
    assert.equal(doc.duration, pts[2]! + durations[2]!);
    assert.equal(track.duration, doc.duration);
    assert.equal(doc.durationSeconds, doc.duration / 100000);
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.dts, sample.duration]),
      pts.map((pts, index) => [pts, pts, durations[index]]));
    assert.deepEqual(track.decodedVideoFrames!.map(frame => [frame.ptsSeconds, frame.durationSeconds]),
      pts.map((pts, index) => [pts / 100000, durations[index]! / 100000]));
    assert.deepEqual(track.decodedVideoFrames!.map(frame => createHash("md5").update(frame.data).digest("hex")), hashes);
    const report = apngAst().probe(input, { showPackets: true });
    assert.equal(report.streams[0]!.time_base, "1/100000");
    assert.deepEqual(report.packets!.map(packet => [packet.pts, packet.duration]),
      pts.map((pts, index) => [pts, durations[index]]));
  });
}
