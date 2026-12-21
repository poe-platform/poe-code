import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg detects motion and consumes its transform file", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(Array.from({ length: 96 * 64 * 4 }, (_, i) => {
    const frame = Math.floor(i / (96 * 64));
    const x = i % 96 - frame * 2, y = Math.floor(i / 96) % 64;
    return x >= 20 && x < 60 && y >= 12 && y < 48 ? 220 : 30;
  }));
  await writeFuseFile(fs, "/in", input);
  for (const [filter, output] of [
    ["vidstabdetect=result=/moves.trf", "/out"],
    ["vidstabtransform=input=/moves.trf", "/stabilized"]
  ] as const) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "96x64", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", output],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((await readFuseFile(fs, output)).length, input.length);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  assert.ok((await readFuseFile(fs, "/moves.trf")).length > 0);
});
