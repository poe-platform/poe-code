import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 YUV420P frames cover all 256 fixed-frequency
// amplitude blocks, the frame offset, the gaps, and the untouched planes.
for (const { pattern, hashes } of [
  { pattern: "amp_luma", hashes: [
    "6baffdf58674a46aa3af85caabeaa7ab01b4a7958062dd176249335e50b3727b",
    "aeb90e139a9155b99b2e25983d8a5572c19a28ae0efa83bcead91e0ddec07898"
  ] },
  { pattern: "amp_chroma", hashes: [
    "ba333ceb9dc548a7c444b808cf6cefcae039f5d9bf468b804418a7f04ed4f39c",
    "000853d4b4278638696fc6cf82461a063bfdd85657b50517098c774d8443dc87"
  ] }
]) {
  for (const option of ["test", "t"]) {
    test(`bundled mptestsrc ${option}=${pattern} preserves native amplitude frames`, async t => {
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
