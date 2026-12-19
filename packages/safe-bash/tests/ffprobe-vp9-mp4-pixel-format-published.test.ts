import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Native libvpx-vp9 lossless encodes of testsrc2=size=64x48:rate=3:duration=1.
// PyAV decoding and the MP4 vpcC depth/chroma fields independently agree.
test("bundled ffprobe preserves VP9 MP4 depth, chroma, profile and timing", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [pixFmt, profile] of [
      ["yuv420p", "Profile 0"],
      ["yuv420p10le", "Profile 2"],
      ["yuv444p12le", "Profile 3"]
    ] as const) {
      const bytes = readFileSync(new URL(`./fixtures/vp9-pixel-format/vp9-${pixFmt}.mp4`, import.meta.url));
      await writeFuseFile(fs, "/input.mp4", bytes);
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-show_streams", "-of", "json", "/input.mp4"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, `${pixFmt}: ${stderr}`);
      assert.equal(stderr, "", pixFmt);
      const { streams } = JSON.parse(stdout);
      assert.equal(streams.length, 1, pixFmt);
      const stream = streams[0];
      assert.equal(stream.codec_name, "vp9");
      assert.equal(stream.codec_tag_string, "vp09");
      assert.equal(stream.pix_fmt, pixFmt);
      assert.equal(stream.profile, profile);
      assert.equal(stream.width, 64);
      assert.equal(stream.height, 48);
      assert.equal(stream.r_frame_rate, "3/1");
      assert.equal(stream.start_time, "0.000000");
      assert.equal(stream.duration, "1.000000");
      assert.equal(stream.nb_frames, "3");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.mp4")), bytes, pixFmt);
    }
  } finally {
    await fs.destroy();
  }
});
