import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Three interleaved PCM16 frames and checksum rows recorded with FFmpeg 7.0.2.
const input = Buffer.from("60f048f430f818fc0000e803d007b80b71f059f441f829fc1100f903e107c90b82f06af452f83afc22000a04f207da0b", "hex");
const checksums = {
  framecrc: "0x3fa01680",
  framehash: "70f918a7d69fad075eeb61acd1a3091b6ade1ab97454a8beee230dd017500914",
  framemd5: "b066936eabc982c681014c40571f08d4"
};

for (const layout of ["7.1(wide-side)", "7.1(wide)", "7.1"]) {
  test(`bundled ffmpeg names ${layout} in every frame checksum format without changing PCM`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const format of ["framecrc", "framehash", "framemd5", "s16le"] as const) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "8", "-i", "/in",
          "-af", `channelmap=0|1|2|3|4|5|6|7:${layout}`, "-c:a", "pcm_s16le", "-bitexact", "-f", format, "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "s16le") {
        assert.deepEqual(output, input);
      } else {
        const headers = format === "framecrc" ? [] : ["#format: frame checksums", "#version: 2",
          `#hash: ${format === "framemd5" ? "MD5" : "SHA256"}`];
        assert.equal(output.toString(), [...headers,
          "#tb 0: 1/8000", "#media_type 0: audio", "#codec_id 0: pcm_s16le", "#sample_rate 0: 8000",
          `#channel_layout_name 0: ${layout}`,
          ...(format === "framecrc" ? [] : ["#stream#, dts,        pts, duration,     size, hash"]),
          `0,          0,          0,        3,       48, ${checksums[format]}`, ""].join("\n"));
      }
    }
  });
}
