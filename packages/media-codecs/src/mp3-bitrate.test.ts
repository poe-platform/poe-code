import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeAudio } from "./index.js";

it("passes fixed MP3 bitrate to LAME without changing the default or VBR quality", () => {
  const pcm = [Float32Array.from({ length: 4410 }, (_, i) => 0.4 * Math.sin(i * 0.1))];
  for (const [bitrate, index] of [[undefined, 5], [128000, 9], [192000, 11]] as const) {
    const output = encodeAudio("mp3", 44100, pcm, bitrate);
    assert.ok(output.packets.length);
    for (const packet of output.packets) assert.equal(packet[2]! >> 4, index);
  }
  assert.deepEqual(encodeAudio("mp3", 44100, pcm, 192000, 2).packets,
    encodeAudio("mp3", 44100, pcm, undefined, 2).packets);
});
