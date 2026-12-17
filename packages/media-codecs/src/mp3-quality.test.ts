import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeAudio, encodeAudio } from "./index.js";

it("selects libmp3lame VBR quality, including fractional quality", () => {
  const pcm = Float32Array.from({ length: 11025 }, (_, i) =>
    0.3 * Math.sin(2 * Math.PI * 440 * i / 44100) + 0.2 * Math.sin(2 * Math.PI * 7319 * i / 44100));
  const outputs = [0, 2.5, 9].map(quality => encodeAudio("mp3", 44100, [pcm], undefined, quality));
  assert.ok(outputs[0]!.packets.reduce((sum, packet) => sum + packet.length, 0) >
    outputs[2]!.packets.reduce((sum, packet) => sum + packet.length, 0));
  assert.notDeepEqual(outputs[0]!.packets, outputs[1]!.packets);
  assert.notDeepEqual(outputs[1]!.packets, outputs[2]!.packets);
  for (const output of outputs) {
    assert.ok(new Set(output.packets.map(packet => packet[2]! >> 4)).size > 1, "VBR varies packet bitrate");
    const frames = [...decodeAudio("MP3", output.packets.map((data, index) => ({
      data, pts: index * output.frameSize, dts: index * output.frameSize, duration: output.frameSize
    })))];
    assert.ok(frames.every(frame => frame.sampleRate === 44100 && frame.channelData.length === 1));
    assert.ok(frames.some(frame => frame.channelData[0]!.some(sample => Math.abs(sample) > 0.1)));
  }
});

it("rejects non-finite quality before initializing an encoder", () => {
  for (const quality of [NaN, Infinity, -Infinity]) {
    assert.throws(() => encodeAudio("mp3", 44100, [new Float32Array(10)], undefined, quality), /quality/);
  }
});

it("uses LAME quality endpoints and FFmpeg fractional quantization", () => {
  const pcm = [Float32Array.from({ length: 4096 }, (_, i) => 0.4 * Math.sin(i * 0.8))];
  for (const [quality, equivalent] of [[-1, 0], [20, 10], [2.504, 2.5]]) {
    assert.deepEqual(encodeAudio("mp3", 44100, pcm, undefined, quality).packets,
      encodeAudio("mp3", 44100, pcm, undefined, equivalent).packets);
  }
});
