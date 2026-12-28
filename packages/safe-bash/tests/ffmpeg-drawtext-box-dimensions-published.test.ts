import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

test("bundled drawtext honors explicit box width and height with transparent text", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(64 * 32 * 3));
  await writeFuseFile(fs, "/font.ttf", decodeFont(dejavuSans));
  for (const [width, height] of [[20, 10], [30, 12]] as const) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x32",
        "-framerate", "2", "-i", "/in", "-vf",
        `drawtext=fontfile=/font.ttf:text=HI:fontsize=8:x=8:y=8:fontcolor=white@0:box=1:boxcolor=red:boxborderw=0:boxw=${width}:boxh=${height}`,
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = new Uint8Array(64 * 32 * 3);
    for (let y = 8; y < 8 + height; y++) {
      for (let x = 8; x < 8 + width; x++) expected[(y * 64 + x) * 3] = 255;
    }
    assert.deepEqual(await readFuseFile(fs, "/out"), expected, `${width}x${height}`);
  }
});
