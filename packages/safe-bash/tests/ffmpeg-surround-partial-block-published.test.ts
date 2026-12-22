import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["s16le", "f32le"]) {
  test(`bundled ffmpeg preserves surround front-left rounding on a partial block (${format})`, async () => {
    const input = Buffer.alloc(1537 * 2 * 2);
    for (let frame = 0; frame < 1537; frame++) for (let channel = 0; channel < 2; channel++) {
      input.writeInt16LE(Math.round((frame < 768 ? 3200 : 6000)
        * Math.sin((0.17 + channel * 0.013) * frame + channel * 0.3)), (frame * 2 + channel) * 2);
    }
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2",
          "-channel_layout", "stereo", "-i", "/in", "-af",
          "surround=chl_in=stereo:chl_out=5.1:win_size=1024", "-f", format, "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 1537 * 6 * (format === "s16le" ? 2 : 4));
      // Recorded native FFmpeg 7.0.2 front-left samples, including frame 624.
      if (format === "s16le") {
        assert.equal(output.readInt16LE(3744 * 2), 615);
        const frontLeft = Buffer.alloc(1537 * 2);
        for (let frame = 0; frame < 1537; frame++) {
          frontLeft.writeInt16LE(output.readInt16LE(frame * 6 * 2), frame * 2);
        }
        assert.equal(createHash("sha256").update(frontLeft).digest("hex"), "f1707a06ef930e33c67d5817d91f7947f3284f8b2a280afcb2415e04ba143f4b");
      } else {
        // Native SIMD and scalar results both lie above the nearest-even tie.
        const sample = output.readFloatLE(3744 * 4) * 32768;
        assert.ok(sample >= 614.50006103515625 && sample <= 614.5001220703125, String(sample));
      }
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
