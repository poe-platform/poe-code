import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Within-renderer equivalences also verified with FFmpeg 5.1.4 WASM;
// no cross-renderer glyph rasterization equality is required.
for (const font of ["DejaVuSans", "DejaVuSansMono"]) {
  test(`bundled drawtext evaluates fontsize expressions per frame with ${font}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const frameBytes = 64 * 64 * 3;
    const input = new Uint8Array(3 * frameBytes);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/font.ttf", readFileSync(new URL(`./fixtures/subtitle-fonts/${font}.ttf`, import.meta.url)));

    const render = async (fontsize: string) => {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-hide_banner", "-nostats", "-v", "error", "-y", "-f", "rawvideo",
          "-pix_fmt", "rgb24", "-s", "64x64", "-r", "2", "-i", "/in", "-vf",
          `drawtext=fontfile=/font.ttf:text=HI:fontcolor=white:fontsize=${fontsize}:x=8:y=8`,
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length, "keep three 64x64 RGB24 frames");
      assert.ok(output.some(value => value > 0), "render visible text");
      return output;
    };

    const literals = [];
    for (const size of [8, 16, 24]) {
      const output = await render(String(size));
      const first = output.subarray(0, frameBytes);
      assert.deepEqual(output.subarray(frameBytes, 2 * frameBytes), first);
      assert.deepEqual(output.subarray(2 * frameBytes), first);
      literals.push(output);
    }
    assert.deepEqual(await render("8+8"), literals[1]);
    assert.deepEqual(await render("h/8"), literals[0]);

    const dynamic = await render("8+8*n");
    for (let frame = 0; frame < literals.length; frame++) {
      assert.deepEqual(dynamic.subarray(frame * frameBytes, (frame + 1) * frameBytes),
        literals[frame]!.subarray(0, frameBytes));
    }
    assert.notDeepEqual(literals[0], literals[1]);
    assert.notDeepEqual(literals[1], literals[2]);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  });
}

for (const fontfile of ["", "fontfile=/font.ttf:"]) test(`bundled drawtext keeps HELLO complete at sizes 12 and 15 (${fontfile || "default font"})`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/font.ttf", readFileSync(new URL(
    "../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url)));
  const rightEdges: number[] = [];
  const frames: Uint8Array[] = [];
  for (const size of [12, 15]) {
    let narrow: Uint8Array | undefined;
    for (const width of [64, 128]) {
      await writeFuseFile(fs, "/in", new Uint8Array(width * 48 * 3));
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", `${width}x48`, "-framerate", "1", "-i", "/in", "-vf",
          `drawtext=${fontfile}text=HELLO:fontsize=${size}:fontcolor=white:x=8:y=8`,
          "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(reserved, 0, "release runtime memory reservations");
      assert.ok(checks > 1, "check the caller budget during rendering");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, width * 48 * 3);
      let right = -1;
      for (let offset = 0; offset < output.length; offset += 3) {
        if (output[offset]! > 0) right = Math.max(right, offset / 3 % width);
      }
      assert.ok(right > 8 && right < 63, "the entire word fits with a black right margin");
      if (width === 64) {
        narrow = output;
        frames.push(output);
        rightEdges.push(right);
      } else {
        for (let row = 0; row < 48; row++) {
          assert.deepEqual(output.subarray(row * width * 3, (row * width + 64) * 3),
            narrow!.subarray(row * 64 * 3, (row + 1) * 64 * 3), "wider canvas preserves every glyph pixel");
        }
      }
    }
  }
  assert.notDeepEqual(frames[0], frames[1], "literal sizes must not share a rounded bitmap scale");
  assert.ok(rightEdges[1]! > rightEdges[0]!, "fontsize 15 increases the word width");
  t.diagnostic(`HELLO rightmost ink columns: ${rightEdges.join(", ")}`);
});
