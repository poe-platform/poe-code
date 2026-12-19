import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, options: string, frames = 1) {
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-framerate", "1", "-i", "/in",
      "-vf", `drawtext=fontfile=/DejaVuSans.ttf:text=I:fontsize=20:x=8:y=8:${options}`,
      "-frames:v", String(frames), "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, frames * 128 * 96 * 3);
  return output;
}

// Recorded @ffmpeg/core 0.12.10 control: black text on a black RGB24 frame
// stays black; fontcolor_expr=black overrides the visible white foreground.
test("bundled drawtext fontcolor_expr overrides fontcolor and keeps empty expressions optional", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL("./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));

  const white = await render(fs, "fontcolor=white");
  assert.ok(white.some(value => value > 0), "white control must render visible glyphs");
  const black = await render(fs, "fontcolor=black");
  assert.deepEqual(black, input);
  assert.deepEqual(await render(fs, "fontcolor=white:fontcolor_expr=black"), black);
  assert.deepEqual(await render(fs, "fontcolor=black:fontcolor_expr=white"), white);
  assert.deepEqual(await render(fs, "fontcolor=white:fontcolor_expr="), white);
  const translucent = await render(fs, "fontcolor=red@0.5:alpha=0.5");
  assert.ok(translucent.some(value => value > 0));
  assert.ok(translucent.every((value, index) => index % 3 === 0 || value === 0));
  assert.deepEqual(await render(fs, "fontcolor=white:fontcolor_expr=ff0000@0.5:alpha=0.5"), translucent);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});

test("bundled drawtext expands fontcolor_expr per frame even when text expansion is disabled", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const frameBytes = 128 * 96 * 3;
  await writeFuseFile(fs, "/in", new Uint8Array(2 * frameBytes));
  await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL("./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
  const white = await render(fs, "fontcolor=white");
  const expanded = await render(fs, "fontcolor=red:fontcolor_expr=white@%{n}:expansion=none", 2);
  assert.deepEqual(expanded.subarray(0, frameBytes), new Uint8Array(frameBytes));
  assert.deepEqual(expanded.subarray(frameBytes), white);
});
