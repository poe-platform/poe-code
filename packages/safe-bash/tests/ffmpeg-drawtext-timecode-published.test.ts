import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, options: string, frames = 1) {
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-framerate", "1", "-i", "/in",
      "-vf", `drawtext=fontfile=/DejaVuSans.ttf:fontsize=20:fontcolor=white:x=8:y=8:${options}`,
      "-frames:v", String(frames), "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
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
  assert.equal(output.length, frames * 128 * 96 * 3);
  return output;
}

// Recorded @ffmpeg/core 0.12.10 controls: each rate spelling renders visible
// timecode on black with empty text. Compare literals within the same renderer.
test("bundled drawtext renders timecode with timecode_rate, r, and rate", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL("../../safe-bash-svg-engine/assets/DejaVuSans.ttf", import.meta.url)));

  assert.deepEqual(await render(fs, "text="), input);
  const literal = await render(fs, "text='00\\:00\\:00\\:00'");
  assert.ok(literal.some(value => value > 0), "literal control must render visible glyphs");
  for (const rate of ["timecode_rate", "r", "rate"]) {
    assert.deepEqual(await render(fs, `text=:timecode='00\\:00\\:00\\:00':${rate}=25`), literal, rate);
  }
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});

test("bundled drawtext advances timecode by frames and retains the text prefix", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const frameBytes = 128 * 96 * 3;
  const input = new Uint8Array(2 * frameBytes);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL("../../safe-bash-svg-engine/assets/DejaVuSans.ttf", import.meta.url)));
  const before = await render(fs, "fontsize=12:text='TC=00\\:00\\:00\\:24'");
  const after = await render(fs, "fontsize=12:text='TC=00\\:00\\:01\\:00'");
  assert.notDeepEqual(before, after);
  // Input timestamps advance by a second; the displayed counter advances by one frame.
  const output = await render(fs, "fontsize=12:text='TC=':timecode='00\\:00\\:00\\:24':timecode_rate=25", 2);
  assert.deepEqual(output.subarray(0, frameBytes), before);
  assert.deepEqual(output.subarray(frameBytes), after);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});
