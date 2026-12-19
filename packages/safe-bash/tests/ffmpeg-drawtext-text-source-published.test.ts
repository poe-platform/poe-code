import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded @ffmpeg/core 0.12.10 leaves a raw frame unchanged when detection
// side data is selected but absent, even when literal text is also supplied.
test("bundled drawtext selects absent detection side data over literal text", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
    "./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
  const drawtext = "drawtext=fontfile=/DejaVuSans.ttf:fontsize=20:fontcolor=white:x=8:y=8";
  for (const [filter, visible] of [
    ["null", false],
    [`${drawtext}:text=I`, true],
    [`${drawtext}:text=I:text_source=side_data_detection_bboxes`, false],
    [`${drawtext}:text_source=side_data_detection_bboxes`, false],
    [`${drawtext}:text=I:box=1:boxcolor=red:borderw=2:text_source=side_data_detection_bboxes`, false]
  ] as const) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf", filter,
        "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    if (visible) assert.ok(output.some(value => value > 0), "literal text must render visible glyphs");
    else assert.deepEqual(output, input, filter);
  }
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});
