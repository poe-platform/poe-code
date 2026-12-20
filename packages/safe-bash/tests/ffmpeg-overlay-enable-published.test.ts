import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg delivers overlay enable commands on matching frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const main = Buffer.from(Array.from({ length: 4 * 24 }, (_, pixel) =>
    [0, 0, 100 + Math.floor(pixel / 24), 255]).flat());
  const overlay = Buffer.from(Array.from({ length: 4 * 4 }, (_, pixel) =>
    [200 + Math.floor(pixel / 4), 0, 0, 255]).flat());
  await writeFuseFile(fs, "/in", main);
  await writeFuseFile(fs, "/in2", overlay);
  await writeFuseFile(fs, "/cmd", Buffer.from("0.25 overlay enable 0;0.5 overlay enable 1;"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error",
      "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "6x4", "-framerate", "4", "-i", "/in",
      "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "2x2", "-framerate", "4", "-i", "/in2",
      "-filter_complex", "[0:v]sendcmd=f=/cmd[m];[m][1:v]overlay=format=rgb[out]",
      "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const expected = Buffer.from(main);
  for (const frame of [0, 2, 3]) {
    for (let row = 0; row < 2; row++) {
      const start = frame * 16 + row * 8;
      expected.set(overlay.subarray(start, start + 8), frame * 96 + row * 24);
    }
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
});
