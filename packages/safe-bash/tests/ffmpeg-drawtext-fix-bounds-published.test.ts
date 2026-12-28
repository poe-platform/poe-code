import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, position: string) {
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-framerate", "1", "-i", "/in",
      "-vf", `drawtext=fontfile=/DejaVuSans.ttf:text=I:fontsize=20:fontcolor=white:${position}`,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.ok(peak > 0, "rendering must reserve caller memory");
  assert.equal(reserved, 0, "rendering must release caller memory");
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 128 * 96 * 3);
  return output;
}

// Recorded @ffmpeg/core 0.12.10 control: x=-20:y=8 is blank by default;
// fix_bounds=1 moves the glyph into the frame. Compare placement within this
// renderer rather than requiring matching glyph rasters across FFmpeg builds.
test("bundled drawtext fix_bounds restores offscreen text and defaults to clipping", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", decodeFont(dejavuSans));

  assert.deepEqual(await render(fs, "x=-20:y=8"), input);
  assert.deepEqual(await render(fs, "x=-20:y=8:fix_bounds=0"), input);
  const visible = await render(fs, "x=0:y=8");
  assert.ok(visible.some(value => value > 0), "the control must render visible text");
  assert.deepEqual(await render(fs, "x=-20:y=8:fix_bounds=1"), visible);

  for (const [offscreen, inside] of [
    ["x=-20:y=-20", "x=0:y=0"],
    ["x=148:y=116", "x=w-text_w:y=h-text_h"]
  ]) {
    const control = await render(fs, inside!);
    assert.ok(control.some(value => value > 0));
    assert.deepEqual(await render(fs, `${offscreen}:fix_bounds=1`), control,
      "both coordinates must move inside the frame without changing the glyph");
  }
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});
