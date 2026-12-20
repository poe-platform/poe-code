import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 samples for the top eye in right-first half-height input.
test("bundled ffmpeg extracts half-height stereo samples with corrected SAR and timing", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.from("111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", "hex"));
    for (const format of ["rawvideo", "framecrc"]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
          "-s", "4x4", "-r", "4", "-i", "/in", "-vf", "setsar=1,stereo3d=in=ab2r:out=mr",
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", format, "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from("111c2718232e1f2a3526313c242f3a2b3641323d4839444f36414c3d4853444f5a4b566149545f505b6657626d5e69745b6671626d7869747f707b866e798475808b7c8792838e99808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3be", "hex"));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#dimensions 0: 4x2"), output.toString());
        assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
        assert.ok(lines.includes("#sar 0: 1/2"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
          [801244288, 1528694776, 2256145264, 2983595752].map((checksum, index) => [0, index, index, 1, 24, checksum]));
      }
    }
  } finally {
    await fs.destroy();
  }
});
