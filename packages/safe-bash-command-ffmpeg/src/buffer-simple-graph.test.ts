import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: explicit buffer sources have no external input pad.
for (const [inputArgs, option, graph, format] of [
  [["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x16"], "-vf",
    "buffer=video_size=16x16:pix_fmt=gray:time_base=1/25", "rawvideo"],
  [["-f", "s16le", "-ar", "8000", "-ac", "1"], "-af",
    "abuffer=sample_rate=8000:sample_fmt=s16:channel_layout=mono", "s16le"]
] as const) {
  for (const output of ["pipe:1", "/new", "/existing"]) {
    it(`rejects ${option} ${graph} before writing ${output}`, async () => {
      const input = Buffer.from(Array.from({ length: 256 }, (_, i) => (41 * i + 31) % 256));
      const volume = Volume.fromJSON({ "/in": input, "/existing": "keep" });
      let stdout = "", stderr = "";
      let checks = 0, reservations = 0, liveBytes = 0;
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-y", "-v", "error", ...inputArgs, "-i", "/in", option, graph,
          "-bitexact", "-f", format, output],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reservations++;
          liveBytes += bytes;
          return () => { liveBytes -= bytes; };
        } }
      }, volume);
      assert.equal(result.exitCode, 234, stderr);
      assert.ok(stderr.includes(`Simple filtergraph '${graph}' was expected to have exactly 1 input and 1 output. However, it had 0 input(s) and 1 output(s).`), stderr);
      assert.equal(stdout, "");
      assert.ok(checks > 0);
      assert.ok(reservations > 0);
      assert.equal(liveBytes, 0);
      assert.equal(volume.existsSync("/new"), false);
      assert.equal(volume.readFileSync("/existing", "utf8"), "keep");
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
