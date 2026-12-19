import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(text: string, spacing = "") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", new Uint8Array(128 * 96 * 3));
    await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
      "../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url)));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
        `drawtext=fontfile=/DejaVuSans.ttf:text=${text}:fontsize=20:fontcolor=white:x=8:y=8${spacing}`,
        "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 128 * 96 * 3);
    return output;
  } finally {
    await fs.destroy();
  }
}

test("bundled drawtext applies line_spacing only between lines", async () => {
  const baseline = await render("I\nI");
  assert.deepEqual(await render("I\nI", ":line_spacing=0"), baseline);
  // Recorded FFmpeg 7.0.2 adds eight pixels between lines for line_spacing=8.
  // Compare glyph rows within this runtime rather than fixing antialiasing pixels.
  const rows: number[] = [];
  for (let y = 0; y < 96; y++) {
    if (baseline.subarray(y * 128 * 3, (y + 1) * 128 * 3).some(value => value > 0)) rows.push(y);
  }
  assert.equal(rows[0], 8);
  const secondLine = rows.find((y, index) => index > 0 && y > rows[index - 1]! + 1);
  assert.ok(secondLine !== undefined, "two separate visible lines must render");
  for (const spacing of [8, -4]) {
    const expected = Buffer.alloc(baseline.length);
    baseline.copy(expected, 0, 0, secondLine * 128 * 3);
    baseline.copy(expected, (secondLine + spacing) * 128 * 3, secondLine * 128 * 3);
    assert.deepEqual(await render("I\nI", `:line_spacing=${spacing}`), expected,
      "the first line stays fixed and only the second line moves by the requested pixels");
  }
  assert.deepEqual(await render("I", ":line_spacing=8"), await render("I"));
});
