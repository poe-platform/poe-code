import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 reference outputs: selected subsampled chroma constrains
// the median window for luma too, including on odd-sized frames.
for (const [format, radius, inputHex, expectedHex] of [
  ["yuv420p", 1,
    "075099e22b74bd064f98e12a73bc05367fc8115aa365aef74089d262abf43d86cf1861aaf33c85ce176091da236cb5fec009529be42dbd064f98e12a73bc054e97e02972bbec357ec710591b64adf63f88",
    "075099992b74744f4f98e173737305367fc8115aa365aef74089d262abab8686cf6161aaf33c858560609191236cb5fec052529b9b2dbd4f4f98e12a73734e4e97977272bbec7e7ec759591b64adf68888"],
  ["yuv422p", 2,
    "075099e22b74bd064f98e12a73bc05367fc8115aa3ec357e65aef74089d21b64ad62abf43d86cf1861aaf33c85ce176091da236cb5fe4790d9c009529be42d76bf08bd064f98e12a73bc054e97e02972bbec357ec71059a2eb341b64adf63f88d11a63",
    "505099984f747373734fbd7373734f367fa3367e7f5a7e7e65aed26489ae4064ad62abaa868662858586863c858561609191b59091d96c90d9c052529b762d9b762d734f4f989897737272989797727272c77e59c77e59a2a2343f6488646464d16363"]
] as const) {
  test(`bundled median shares the ${format} chroma radius with luma`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(inputHex, "hex");
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "5x3", "-framerate", "4", "-i", "/in.raw",
          "-vf", `median=radius=${radius}:radiusV=0:planes=15:percentile=0.5`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from(expectedHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
