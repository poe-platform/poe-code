import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/wav-stream-start.json", import.meta.url), "utf8")) as {
  inputHex: string;
  stdoutHex: string;
};
const bytes = Buffer.from(fixture.inputHex, "hex");
const expected = JSON.parse(Buffer.from(fixture.stdoutHex, "hex").toString()).streams;

for (const options of [{}, { showPackets: true }, { showFrames: true }, { showPackets: true, showFrames: true }]) {
  it(`omits undeclared WAV stream starts with ${JSON.stringify(options)}`, async () => {
    const results = [wavAst().probe(bytes, options),
      await probeWavSource({ size: bytes.length, async read(offset, length) {
        assert.ok(offset + length <= 44, "probing must not read PCM payload");
        return bytes.subarray(offset, offset + length);
      } }, options),
      await probeWavStream((async function* () {
        for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
      })(), options)];
    for (const result of results) {
      assert.equal(JSON.stringify(result.streams.map(({ start_pts, start_time }) => ({ start_pts, start_time }))), JSON.stringify(expected));
      if (options.showPackets) {
        assert.deepEqual(Array.from(result.packets!, ({ pts, pts_time, dts, dts_time }) => ({ pts, pts_time, dts, dts_time })),
          [{ pts: 0, pts_time: "0.000000", dts: 0, dts_time: "0.000000" }]);
      }
      if (options.showFrames) {
        assert.deepEqual(Array.from(result.frames!, ({ pts, pts_time }) => ({ pts, pts_time })), [{ pts: 0, pts_time: "0.000000" }]);
      }
    }
  });
}
