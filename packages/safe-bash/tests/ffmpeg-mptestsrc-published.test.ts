import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 YUV420P frames include all 64 frequency blocks,
// the changing amplitude, untouched planes, and the background between blocks.
for (const { pattern, hashes } of [
  { pattern: "freq_luma", hashes: [
    "7403216607b1e4b966ee6739bd0ee4fa06ba521a9cae892e855b83184e327f65",
    "ac04c97192d94a664d26f2f92aaff1d186fab6cb96dc05ead56ad8289969779d"
  ] },
  { pattern: "freq_chroma", hashes: [
    "fb68d57ca69bb952e548328afd6b4e1c658b7ac19a9e4988bd9482ee86f6fbdf",
    "31f34177f7b56164d149d56bcdb6ec3709a35fdd75b1df3ca806d5b6e00de34f"
  ] }
]) {
  for (const option of ["test", "t"]) {
    test(`bundled mptestsrc ${option}=${pattern} preserves native frequency frames`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const frames = option === "test" ? 2 : 1;
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
          `mptestsrc=r=4:d=0.5:${option}=${pattern}`, "-frames:v", String(frames),
          "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const bytes = await readFuseFile(fs, "/out");
      const frameSize = 512 * 512 * 3 / 2;
      assert.equal(bytes.length, frameSize * frames);
      for (let frame = 0; frame < frames; frame++) {
        assert.equal(createHash("sha256").update(bytes.subarray(frame * frameSize, (frame + 1) * frameSize)).digest("hex"),
          hashes[frame], `frame ${frame}`);
      }
    });
  }
}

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
