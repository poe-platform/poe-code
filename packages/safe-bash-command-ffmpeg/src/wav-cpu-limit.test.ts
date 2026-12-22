import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 PCM WAV: mono, 8000 Hz, 4224 signed 16-bit samples.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 8448 }, (_, i) => i % 256))
]);

for (const bitexact of [false, true]) {
  for (const limited of [false, true]) {
    it(`${bitexact ? "bitexact" : "metadata"} PCM WAV ${limited ? "stops at the CPU limit" : "preserves recorded PCM and headers"}`, async (t) => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      let stdoutBytes = 0;
      if (limited) {
        let now = 0;
        t.mock.method(Date, "now", () => now += 2);
      }
      const execution = executeWithVolume(createFfmpegCommand({ limits: { maxCpuMs: limited ? 1 : Infinity } }), {
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        args: ["-y", "-i", "/in", ...(bitexact ? ["-bitexact"] : []), "-f", "wav", "/out"],
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      if (limited) {
        await assert.rejects(execution, { name: "MediaLimitExceededError", limitName: "maxCpuMs" });
        assert.equal(volume.existsSync("/out"), false);
      } else {
        assert.equal((await execution).exitCode, 0, stderr);
        const output = volume.readFileSync("/out") as Buffer;
        if (bitexact) assert.deepEqual(output, input);
        else {
          assert.equal(output.length, 8526);
          assert.deepEqual(output.subarray(78), input.subarray(44));
          assert.equal(output.subarray(36, 40).toString(), "LIST");
          assert.equal(output.subarray(44, 48).toString(), "INFO");
          assert.equal(output.subarray(70, 74).toString(), "data");
        }
      }
      assert.equal(stdoutBytes, 0);
    });
  }
}
