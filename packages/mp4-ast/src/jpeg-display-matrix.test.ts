import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";

// FFprobe 5.1.4 rotations; full fixed-point matrices from FFmpeg 7.0.2 mjpegdec.c.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/jpeg-display-matrix.json", import.meta.url), "utf8"));
const jpeg = Buffer.from(fixture.jpegHex, "hex");
const plugin = image2Ast();
const pixels = plugin.parse(jpeg).tracks[0]!.decodedVideoFrames![0]!.data;
for (const little of [true, false]) for (const { orientation, sideData } of fixture.cases) {
  it(`exposes JPEG orientation ${orientation} in ${little ? "little" : "big"}-endian frame data`, () => {
    const exif = Buffer.from(little
      ? "ffe1002245786966000049492a0008000000010012010300010000000100000000000000"
      : "ffe100224578696600004d4d002a00000008000101120003000000010001000000000000", "hex");
    new DataView(exif.buffer, exif.byteOffset, exif.byteLength).setUint16(28, orientation, little);
    const input = orientation ? Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]) : jpeg;
    const probe = plugin.probe(input, { showFrames: true, showPackets: true });
    assert.equal(probe.frames!.length, 1);
    assert.deepEqual(probe.frames![0]!.side_data_list, sideData);
    assert.equal(probe.frames![0]!.width, 4);
    assert.equal(probe.frames![0]!.height, 2);
    assert.equal(probe.streams[0]!.side_data_list, undefined);
    assert.equal(probe.packets![0]!.side_data_list, undefined);
    assert.deepEqual(plugin.parse(input).tracks[0]!.decodedVideoFrames![0]!.data, pixels);
  });
}
