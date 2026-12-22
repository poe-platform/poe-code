import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 framecrc reports. The interval selects the pattern,
// while duration and the output frame limit independently end the clip.
for (const option of ["m", "max_frames"]) {
  for (const interval of [1, 2]) {
    for (const { rate, limit, frames } of [
      { rate: 2, limit: 4, frames: 3 },
      { rate: 3, limit: 4, frames: 4 },
      { rate: 3, limit: 2, frames: 2 }
    ]) {
      test(`bundled mptestsrc all ${option}=${interval}, rate=${rate}, limit=${limit}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
            `mptestsrc=rate=${rate}:duration=1:test=all:${option}=${interval}`,
            "-frames:v", String(limit), "-fps_mode", "passthrough", "-pix_fmt", "yuv420p",
            "-bitexact", "-f", "framecrc", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const checksums = interval === 1
          ? ["e8800f00", "e8800f00", "e8800f00", "e8800f00"]
          : ["e8800f00", "85acf0d1", "e8800f00", "8b08eef1"];
        const expected = `#tb 0: 1/${rate}\n#media_type 0: video\n#codec_id 0: rawvideo\n` +
          "#dimensions 0: 512x512\n#sar 0: 1/1\n" +
          checksums.slice(0, frames).map((checksum, index) =>
            `0,          ${index},          ${index},        1,   393216, 0x${checksum}\n`).join("");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), expected);
      });
    }
  }
}

test("bundled mptestsrc preserves native 512x512 RGB24 frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "mptestsrc=rate=4",
      "-frames:v", "4", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const bytes = await readFuseFile(fs, "/out");
  assert.equal(bytes.length, 512 * 512 * 4 * 3);
  // Recorded FFmpeg 7.0.2 output; detailed sample/resource coverage belongs to the runtime package.
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "77c60d6a6ab9d9dbfc344a2fc11540e3d132be1e74430d33204b7753a6c15c60");
});
