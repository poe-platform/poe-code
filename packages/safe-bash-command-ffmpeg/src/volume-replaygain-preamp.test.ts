import assert from "node:assert/strict";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/volume-replaygain-preamp.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: mono FLAC with track gain -6.0206 dB.
// Input and complete PCM16 output bytes are gzip/base64 encoded.
for (const fixture of fixtures) {
  for (const bound of ["min", "max"] as const) {
    const values = [bound, bound === "min" ? "-15" : "15"];
    for (const value of values) {
      it(`matches tagged replaygain_preamp=${value} for ${fixture.samples} samples`, async () => {
        const fs = Volume.fromJSON({ "/in": gunzipSync(Buffer.from(fixture.input, "base64")) });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-i", "/in", "-af",
            `volume=replaygain=track:replaygain_noclip=0:replaygain_preamp=${value}`, "-f", "s16le", "/out"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, fs);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(fs.existsSync("/out"), true);
        assert.deepEqual(fs.readFileSync("/out"), gunzipSync(Buffer.from(fixture[bound], "base64")));
      });
    }
  }
  for (const value of [-15.01, 15.01, 20, -60, 60, -61, 61]) {
    it(`rejects tagged replaygain_preamp=${value} for ${fixture.samples} samples without PCM output`, async () => {
      const fs = Volume.fromJSON({ "/in": gunzipSync(Buffer.from(fixture.input, "base64")) });
      let stderr = "";
      const stdout: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-i", "/in", "-af",
          `volume=replaygain=track:replaygain_noclip=0:replaygain_preamp=${value}`, "-f", "s16le", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, fs);
      // FFmpeg 7.0.2 rejects these recorded values with ERANGE and no output.
      assert.equal(result.exitCode, 222, stderr);
      assert.ok(stderr.includes("replaygain_preamp"), stderr);
      assert.ok(stderr.includes("out of range [-15 - 15]"), stderr);
      assert.deepEqual(Buffer.concat(stdout), Buffer.alloc(0));
      assert.equal(fs.existsSync("/out"), false);
    });
  }
}
