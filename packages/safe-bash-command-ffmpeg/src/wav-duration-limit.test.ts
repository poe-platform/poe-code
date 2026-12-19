import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const maxDurationSeconds of [0.01, 0.1]) {
  it(`enforces PCM WAV input duration ${maxDurationSeconds} before replacing the destination`, async () => {
    const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800).fill(1000 / 32768)] });
    const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input), "/out.wav": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxDurationSeconds } }), {
      command: "ffmpeg", args: ["-y", "-i", "/in.wav", "-af", "volume=0.5", "/out.wav"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (maxDurationSeconds < 0.1) {
      assert.equal(result.exitCode, 1, stderr);
      assert.match(stderr, /maxDurationSeconds/);
      assert.equal(volume.readFileSync("/out.wav", "utf8"), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      const output = parseWav(volume.readFileSync("/out.wav") as Buffer);
      assert.deepEqual(output.tracks[0]!.decodedAudio!.channelData[0], new Float32Array(800).fill(500 / 32768));
    }
  });
}
