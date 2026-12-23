import assert from "node:assert/strict";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { probeMkv } from "./containers/mkv.js";
import fixtures from "./fixtures/mkv-pcm-bitrate.json" with { type: "json" };

for (const fixture of fixtures) {
  it(`reports nominal PCM bitrate independently of the Matroska origin: ${fixture.name}`, () => {
    const bytes = gunzipSync(Buffer.from(fixture.gzip, "base64"));
    const stream = probeMkv(bytes).streams[1]!;
    assert.equal(stream.bit_rate, fixture.expected.streams[0]!.bit_rate);
    assert.equal(stream.start_time, fixture.expected.streams[0]!.start_time);
  });
}
