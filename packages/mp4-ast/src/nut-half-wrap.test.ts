import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { nutAst } from "./containers/nut.js";

// FFmpeg 7.0.2: 4x3 RGB24 at 10 fps, setpts=N+floor(N/2), N*N,
// N+floor(N/2)+3, or N+3; -fps_mode passthrough -enc_time_base 1:10
// -c:v rawvideo -fflags +bitexact -f nut. Fine control: 20 fps, N+6, 1:20.
// Each pixel channel is (20 + 23*frame + 7*x + 11*y + 17*channel) % 256.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/nut-half-wrap.json", import.meta.url), "utf8")) as {
  name: string; input: string; pts: number[];
}[];

for (const fixture of fixtures) it(`reconstructs NUT ${fixture.name} timestamps across the positive half-wrap boundary`, () => {
  const bytes = Buffer.from(fixture.input, "hex");
  const track = nutAst().parse(bytes).tracks[0]!;
  assert.equal(track.timescale, 81920);
  assert.deepEqual(track.samples.map(sample => sample.pts), fixture.pts);
  assert.deepEqual(track.samples.map(sample => sample.dts), fixture.pts);
  for (const [frame, sample] of track.samples.entries()) {
    assert.deepEqual([...sample.data], Array.from({ length: 36 }, (_, i) =>
      (20 + 23 * frame + 7 * (Math.floor(i / 3) % 4) + 11 * Math.floor(i / 12) + 17 * (i % 3)) % 256));
    assert.deepEqual(sample.data, bytes.subarray(sample.offset!, sample.offset! + sample.size));
  }
});
