import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const channels of [1, 2]) {
  for (const maxStreams of [0, 1]) {
    it(`admits ${channels}-channel WAV as one stream with maxStreams=${maxStreams}`, async () => {
      const input = encodeWav({ sampleRate: 8000,
        channels: Array.from({ length: channels }, () => new Float64Array(800).fill(1000 / 32768)) });
      const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input), "/out.wav": "KEEP" });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: { maxStreams } }), {
        command: "ffmpeg", args: ["-y", "-i", "/in.wav", "-af", "volume=0.5", "/out.wav"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, maxStreams === 0 ? 1 : 0, stderr);
      if (maxStreams === 0) {
        assert.match(stderr, /maxStreams/);
        assert.equal(volume.readFileSync("/out.wav", "utf8"), "KEEP");
      } else {
        const output = parseWav(volume.readFileSync("/out.wav") as Buffer);
        assert.equal(output.tracks.length, 1);
        assert.deepEqual(output.tracks[0]!.decodedAudio!.channelData,
          Array.from({ length: channels }, () => new Float32Array(800).fill(500 / 32768)));
      }
    });
  }
}
