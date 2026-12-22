import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.alloc(64 * 2 * 8);
for (let frame = 0; frame < 64; frame++) {
  for (let channel = 0; channel < 2; channel++) {
    input.writeDoubleLE((((frame * (3 + channel)) % 19) - 9) / 128, (frame * 2 + channel) * 8);
  }
}

// Recorded FFmpeg 7.0.2 f64le output, 64 stereo frames at 8 kHz:
// -af asetnsamples=n=32:p=0,FILTER -f f64le /out
// Hertz and Q recordings are byte-identical. kHz uses the same native alpha.
// Hash the entire stream to include independent channel history across packets.
for (const [filter, expected] of [
  ["bandpass=f=1000", "8b6461e8a2d6ee800eb259a5c24161ad65da08dffc2d2092a920b5dc1679d6ae"],
  ["equalizer=f=1000:g=12", "d0f5880f04030d8fc6b4ba7fa92a51d3c723193774c94a3dfb4a3c28e986bacd"]
] as const) {
  for (const width of ["t=h:w=200", "width_type=h:w=200", "t=q:w=5", "t=k:w=0.2"]) {
    it(`matches native binary64 output for ${filter}:${width}`, async () => {
      const fs = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", `asetnsamples=n=32:p=0,${filter}:${width}`, "-f", "f64le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, fs);
      assert.equal(result.exitCode, 0, stderr);
      const output = fs.readFileSync("/out") as Buffer;
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    });
  }
}
