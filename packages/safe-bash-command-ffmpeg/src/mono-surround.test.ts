import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

for (const inputChannels of [1, 2]) {
  for (const channels of [4, 5, 6, 7, 8]) {
    it(`preserves layout and samples when upmixing ${inputChannels} to ${channels} channels`, async () => {
      const samples = Array.from({ length: 800 }, (_, i) => (i % 2 ? -1 : 1) * (12000 + 2 * (i % 50)));
      const input = encodeWav({ sampleRate: 8000, channels: Array.from({ length: inputChannels }, (_, c) => Float64Array.from(samples, value => value / 32768 / (c + 1))) });
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in.wav", input);
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-y", "-v", "error", "-i", "/in.wav", "-ac", String(channels), "-c:a", "pcm_s16le", "/out.wav"],
        cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out.wav") as Buffer;
      const audio = parseWav(output).tracks[0]!.decodedAudio!;
      assert.equal(audio.channels, channels);
      assert.equal(output.readUInt16LE(20), 0xfffe);
      assert.equal(audio.channelMask, [0x107, 0x37, 0x3f, 0x70f, 0x63f][channels - 4]);
      assert.equal(audio.channelData[0]!.length, samples.length);
      // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 confirmed these masks and the full
      // PCM matrix: mono occupies center; stereo retains left/right; other channels are silent.
      const expected = samples.flatMap(sample => Array.from({ length: channels }, (_, channel) => inputChannels === 1 ? (channel === 2 ? sample : 0) : (channel < 2 ? sample / (channel + 1) : 0)));
      const actual = samples.flatMap((_, i) => audio.channelData.map(channel => channel[i]! * 32768));
      assert.deepEqual(actual, expected);

    });
  }
}
