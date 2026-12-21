import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-noise-temporal.json" with { type: "json" };

// FFmpeg 7.0.2: three YUVA444P frames with independently advancing plane noise.
test("bundled FFmpeg refreshes temporal uniform noise on every YUVA plane", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(fixture.input, "hex");
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", fixture.filter,
      "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), fixture.output);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
