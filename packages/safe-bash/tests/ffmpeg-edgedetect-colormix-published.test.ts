import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-edgedetect-colormix.json" with { type: "json" };

// Recorded 32x24 samples qualified against FFmpeg n7.0.2's BT.601
// yuv2gbrp_full_X_c conversion and edge_common/edge_template algorithms.
// Keep the negotiated conversion, filter, and final conversion independently covered.
for (const [name, source, target, filter, inputHex, expectedHex] of [
  ["YUV444 colormix", "yuv444p", "yuv444p", true, reference.yuv, reference.filteredYuv],
  ["YUV444 to GBR", "yuv444p", "gbrp", false, reference.yuv, reference.gbr],
  ["native GBR colormix", "gbrp", "gbrp", true, reference.gbr, reference.filteredGbr],
  ["filtered GBR to YUV444", "gbrp", "yuv444p", false, reference.filteredGbr, reference.filteredYuv]
] as const) {
  test(`bundled ffmpeg preserves negotiated samples for ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", source,
        "-video_size", "32x24", "-framerate", "4", "-i", "/in",
        ...(filter ? ["-vf", "edgedetect=mode=colormix"] : []),
        "-vsync", "0", "-pix_fmt", target, "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
